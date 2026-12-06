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
} from '../src/follow-up-jobs.mjs';
import { isMergeDisabledForJobRepository } from '../src/ama/effective-policy.mjs';
import { ensureReviewStateSchema, openReviewStateDb } from '../src/review-state.mjs';

const DISABLED_REPO = 'example-org/no-merge-repo';
const MERGE_REPO = 'example-org/merge-repo';
const HEAD = '1'.repeat(40);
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

const policy = () => ({ strictNonBlockingRemediation: false, disabledRepositories: [DISABLED_REPO] });
// A merge-authority domain that remediates non-blocking findings (otherwise a
// Comment-only review is settled clean and never reaches the claim guard).
const strictPolicy = () => ({ strictNonBlockingRemediation: true, disabledRepositories: [DISABLED_REPO] });

function setup(t, repo, extra = {}, loadPolicyImpl = policy) {
  const rootDir = mkdtempSync(join(tmpdir(), 'rdxcommentonly02-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  mkdirSync(join(rootDir, 'domains'));
  copyFileSync(new URL('../domains/code-pr.json', import.meta.url), join(rootDir, 'domains', 'code-pr.json'));
  const db = openReviewStateDb(rootDir);
  try {
    ensureReviewStateSchema(db);
    db.prepare(`INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,pr_state,revision_ref,domain_id)
      VALUES (?,?,?,'codex','open',?,'code-pr')`).run(repo, 9, AT, HEAD);
  } finally {
    db.close();
  }
  const { job } = createFollowUpJob({
    branch: 'fixture/remediation', rootDir, repo, prNumber: 9, reviewerModel: 'claude',
    linearTicketId: null, revisionRef: HEAD, reviewBody: BODY, reviewPostedAt: AT, critical: false,
    singleReview: APPLIED, loadPolicyImpl, ...extra,
  });
  return { rootDir, job };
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
});

test('repository name case does not change the result', t => {
  const { rootDir, job } = setup(t, DISABLED_REPO.toUpperCase());
  assert.equal(job.remediationPlan.currentRound, 0);
  assert.equal(claim(rootDir).job.remediationPlan.currentRound, 1);
  assert.equal(isMergeDisabledForJobRepository({ rootDir, repo: 'Example-Org/MERGE-repo', domainId: 'code-pr',
    loadPolicyImpl: policy }), false);
});

test('an unreadable policy leaves single review unchanged', () => {
  assert.equal(isMergeDisabledForJobRepository({ rootDir: '/nonexistent', repo: DISABLED_REPO, domainId: 'code-pr',
    loadPolicyImpl: () => { throw new Error('unreadable'); } }), false);
});
