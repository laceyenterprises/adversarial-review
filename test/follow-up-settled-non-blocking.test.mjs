// Regression: the non-blocking settled-clean deadlock (agent-os#5671/#5672/#5673).
//
// A comment-only review carrying non-blocking findings was classified here as
// settled-clean, so the follow-up job stopped with "no remediation coding
// session is required". Meanwhile `isEligibleForAmaClosure` refused closure with
// `non-blocking-findings-present`. Nothing remediated, nothing merged, nothing
// escalated — three PRs sat 90-140 minutes with no closer lease ever acquired,
// while every liveness surface stayed green.
//
// `docs/SPEC-merge-authority-v2.md` forbids exactly this: strict_mode (default
// on) routes non-blocking findings to `remediate`, and exhaustion "always closes
// by landing, never by abandoning… never an indefinite wait".
//
// These pin that this module and `src/ama/eligibility.mjs` agree.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  classifyFollowUpCriticality,
  buildFollowUpJob,
  createFollowUpJob,
  claimNextFollowUpJob,
  getFollowUpJobDir,
  writeFollowUpJob,
  isSettledCleanClassification,
  isSettledReviewJob,
} from '../src/follow-up-jobs.mjs';

const review = ({ verdict, blocking = '- None.', nonBlocking = '- None.' }) => `## Adversarial Review — Gemini

## Summary
Synthetic body for the settled-clean predicate.

## Blocking issues
${blocking}

## Non-blocking issues
${nonBlocking}

## Verdict
${verdict}
`;

const A_NON_BLOCKING_FINDING = `- **Fragile HTML attribute regex**
  - **File:** \`x.mjs\`
  - **Lines:** \`20\`
  - **Problem:** regex too strict.
  - **Why it matters:** silent miss.
  - **Recommended fix:** relax it.`;

const A_BLOCKING_FINDING = `- **Cross-user ownership change**
  - **File:** \`y.mjs\`
  - **Lines:** \`10\`
  - **Problem:** chmod crashes for non-owner.
  - **Why it matters:** permanent break.
  - **Recommended fix:** escalate properly.`;

test('comment-only with NO findings stays settled clean', () => {
  const c = classifyFollowUpCriticality(review({ verdict: 'Comment only' }));
  assert.equal(c.critical, false);
  assert.equal(c.nonBlockingFindingState, 'known');
  assert.equal(c.nonBlockingFindingCount, 0);
  assert.equal(isSettledCleanClassification(c), true);
});

test('comment-only WITH non-blocking findings is NOT settled clean under strict mode', () => {
  const c = classifyFollowUpCriticality(
    review({ verdict: 'Comment only', nonBlocking: A_NON_BLOCKING_FINDING }),
  );
  assert.equal(c.critical, false, 'non-blocking findings must not make it critical');
  assert.equal(c.nonBlockingFindingCount, 1);
  assert.equal(
    isSettledCleanClassification(c, { strictNonBlockingRemediation: true }),
    false,
    'this is the deadlock: it must owe a remediation round, not stop',
  );
});

test('non-blocking-only trigger is distinct from a mixed or blocking review', () => {
  const input = { repo: 'example/repo', prNumber: 72, reviewerModel: 'codex' };
  const nonBlocking = buildFollowUpJob({ ...input, reviewBody: review({ verdict: 'Comment only', nonBlocking: A_NON_BLOCKING_FINDING }) });
  const mixed = buildFollowUpJob({ ...input, reviewBody: review({ verdict: 'Request changes', blocking: A_BLOCKING_FINDING, nonBlocking: A_NON_BLOCKING_FINDING }) });
  assert.equal(nonBlocking.nonBlockingOnly, true);
  assert.equal(mixed.nonBlockingOnly, false);
});

test('second non-blocking review stops at one round while blocking review restores risk budget', () => {
  const rootDir = mkdtempSync(join(tmpdir(), 'remwaste-'));
  try {
    const input = { rootDir, repo: 'example/repo', prNumber: 72, reviewerModel: 'codex' };
    const first = createFollowUpJob({ branch: 'fixture/remediation', ...input, reviewBody: review({ verdict: 'Comment only', nonBlocking: A_NON_BLOCKING_FINDING }) });
    assert.equal(first.job.nonBlockingOnly, true);
    rmSync(first.jobPath);
    const completedDir = getFollowUpJobDir(rootDir, 'completed');
    mkdirSync(completedDir, { recursive: true });
    writeFollowUpJob(join(completedDir, `${first.job.jobId}.json`), {
      ...first.job, status: 'completed', completedAt: new Date().toISOString(),
      remediationWorker: { state: 'completed', model: 'codex' },
      remediationPlan: { ...first.job.remediationPlan, currentRound: 1 },
    });
    const second = createFollowUpJob({ branch: 'fixture/remediation', ...input, priorCompletedRounds: 1, reviewPostedAt: '2026-09-27T12:00:00Z', reviewBody: review({ verdict: 'Comment only', nonBlocking: A_NON_BLOCKING_FINDING }) });
    assert.equal(second.job.nonBlockingRoundsBefore, 1);
    const stopped = claimNextFollowUpJob({ rootDir, returnStopped: true });
    assert.equal(stopped.reason, 'max-rounds-reached');
    const blocking = createFollowUpJob({ branch: 'fixture/remediation', ...input, priorCompletedRounds: 1, reviewPostedAt: '2026-09-27T12:01:00Z', reviewBody: review({ verdict: 'Request changes', blocking: A_BLOCKING_FINDING }) });
    assert.equal(blocking.job.nonBlockingOnly, false);
    assert.equal(claimNextFollowUpJob({ rootDir }).job.remediationPlan.currentRound, 2);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('approved WITH non-blocking findings is NOT settled clean under strict mode', () => {
  const c = classifyFollowUpCriticality(
    review({ verdict: 'Approved', nonBlocking: A_NON_BLOCKING_FINDING }),
  );
  assert.equal(isSettledCleanClassification(c, { strictNonBlockingRemediation: true }), false);
});

test('strict_non_blocking_remediation=false permits settling over known non-blocking findings', () => {
  const c = classifyFollowUpCriticality(
    review({ verdict: 'Comment only', nonBlocking: A_NON_BLOCKING_FINDING }),
  );
  assert.equal(isSettledCleanClassification(c, { strictNonBlockingRemediation: false }), true);
});

test('an unparseable non-blocking section is not settled clean', () => {
  // Mirrors eligibility's `non-blocking-findings-unknown` refusal: unknown must
  // owe a round rather than short-circuit closure.
  const body = `## Adversarial Review\n\n## Blocking issues\n- None.\n\n## Verdict\nComment only\n`;
  const c = classifyFollowUpCriticality(body);
  assert.equal(c.nonBlockingFindingState, 'unknown');
  assert.equal(c.nonBlockingFindingCount, 0);
  assert.equal(isSettledCleanClassification(c), false);
});

test('request-changes is never settled clean regardless of non-blocking state', () => {
  const c = classifyFollowUpCriticality(
    review({ verdict: 'Request changes', blocking: A_BLOCKING_FINDING }),
  );
  assert.equal(c.critical, true);
  assert.equal(isSettledCleanClassification(c), false);
  assert.equal(isSettledCleanClassification(c, { strictNonBlockingRemediation: false }), false);
});

test('isSettledReviewJob owes a round for a comment-only job with non-blocking findings', () => {
  const job = {
    reviewBody: review({ verdict: 'Comment only', nonBlocking: A_NON_BLOCKING_FINDING }),
  };
  assert.equal(isSettledReviewJob(job, { strictNonBlockingRemediation: true }), false, 'must not be stopped as settled');
});

test('the default job domain cannot settle advisories while the PR domain is unknown', () => {
  const rootDir = mkdtempSync(join(tmpdir(), 'remwaste-domain-'));
  try {
    const job = buildFollowUpJob({ repo: 'example/repo', prNumber: 72,
      reviewBody: review({ verdict: 'Comment only', nonBlocking: A_NON_BLOCKING_FINDING }) });
    assert.equal(job.domainId, 'code-pr');
    assert.equal(isSettledReviewJob(job, { rootDir }), false);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('isSettledReviewJob still settles a genuinely clean comment-only job', () => {
  assert.equal(isSettledReviewJob({ reviewBody: review({ verdict: 'Comment only' }) }), true);
});

test('operator retrigger override still wins over settled classification', () => {
  const job = {
    reviewBody: review({ verdict: 'Comment only' }),
    remediationPlan: { nextAction: { operatorOverride: true } },
  };
  assert.equal(isSettledReviewJob(job), false);
});
