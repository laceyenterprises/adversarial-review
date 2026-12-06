// RDXCOMMENTONLY-01: a Comment-only review with non-blocking findings is only
// "settled" (deferred to the backlog) where an autonomous merge path exists.
// In a repository whose merge authority is disabled nothing would merge it, so
// the review stays owed to the normal automatic remediation round.

import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createFollowUpJob,
  isSettledReviewJob,
  readFollowUpJob,
} from '../src/follow-up-jobs.mjs';
import { stopTerminalPendingFollowUpJob } from '../src/follow-up-active-defer.mjs';
import { readMergeAuthorityDomain, resolveMergeAuthorityStrictMode } from '../src/ama/effective-policy.mjs';
import { ensureReviewStateSchema, openReviewStateDb } from '../src/review-state.mjs';

const DISABLED_REPO = 'example-org/no-merge-repo';
const MERGE_REPO = 'example-org/merge-repo';
const HEAD = '1'.repeat(40);
const AT = '2026-01-01T00:00:00.000Z';

const FINDING = `- **Rename a helper for clarity**
  - **File:** \`src/example.mjs\`
  - **Lines:** \`12\`
  - **Problem:** the name hides the side effect.
  - **Why it matters:** readers miss the write.
  - **Recommended fix:** rename it.`;

function review({ blocking = '- None.', nonBlocking = '- None.', verdict = 'Comment only' }) {
  return ['## Summary', 'Synthetic review.', '', '## Blocking issues', blocking, '',
    '## Non-blocking issues', nonBlocking, '', '## Verdict', verdict].join('\n');
}

const COMMENT_WITH_FINDING = review({ nonBlocking: FINDING });
const COMMENT_ZERO = review({});
const BLOCKING = review({ blocking: FINDING, verdict: 'Request changes' });

// Mirrors the merged config: deferral is the domain policy, the repository
// fence comes from the shared merge-authority config.
const policy = () => ({ strictNonBlockingRemediation: false, disabledRepositories: [DISABLED_REPO] });

function fixture(t, { repo, body }) {
  const rootDir = mkdtempSync(join(tmpdir(), 'rdxcommentonly-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  // The settle decision fails closed without a recorded domain, so record
  // the stock code-pr domain for the PR like production does.
  mkdirSync(join(rootDir, 'domains'));
  copyFileSync(new URL('../domains/code-pr.json', import.meta.url), join(rootDir, 'domains', 'code-pr.json'));
  const db = openReviewStateDb(rootDir);
  try {
    ensureReviewStateSchema(db);
    db.prepare(`INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,pr_state,revision_ref,domain_id)
      VALUES (?,?,?,'codex','open',?,'code-pr')`).run(repo, 7, AT, HEAD);
  } finally {
    db.close();
  }
  const created = createFollowUpJob({
    branch: 'fixture/remediation', rootDir, repo, prNumber: 7, reviewerModel: 'claude',
    linearTicketId: null, revisionRef: HEAD, reviewBody: body, reviewPostedAt: AT,
    critical: false, maxRemediationRounds: 2,
  });
  return { rootDir, created, prNumber: 7 };
}

function savedJob(t, repo, body) {
  const { rootDir, created, prNumber } = fixture(t, { repo, body });
  return { job: readFollowUpJob(created.jobPath), rootDir, prNumber };
}

for (const [repo, strict] of [
  [DISABLED_REPO, true], [DISABLED_REPO.toUpperCase(), true],
  [MERGE_REPO, false], [MERGE_REPO.toUpperCase(), false],
]) {
  test(`configured merge fence resolves comment-only settlement for ${repo}`, t => {
    // Record the exact spelling in SQLite so the uppercase cases reach policy resolution.
    const { job, rootDir, prNumber } = savedJob(t, repo, COMMENT_WITH_FINDING);
    assert.equal(job.repo, repo);
    assert.equal(readMergeAuthorityDomain({ rootDir, repo, prNumber }), 'code-pr');
    writeFileSync(join(rootDir, 'config.yaml'), `roles:
  adversarial:
    merge_authority:
      disabled_repositories: [${DISABLED_REPO}]
`);
    assert.equal(resolveMergeAuthorityStrictMode({ rootDir, repo, prNumber }), strict);
    assert.equal(isSettledReviewJob(job, { rootDir }), !strict);
  });
}

test('blocking findings are never settled, in either kind of repository', t => {
  for (const repo of [DISABLED_REPO, MERGE_REPO]) {
    const { job, rootDir } = savedJob(t, repo, BLOCKING);
    assert.equal(isSettledReviewJob(job, { rootDir, loadPolicyImpl: policy }), false, repo);
  }
});

test('zero-finding comment-only review is settled in a disabled-merge repository', t => {
  const { job, rootDir } = savedJob(t, DISABLED_REPO, COMMENT_ZERO);
  assert.equal(isSettledReviewJob(job, { rootDir, loadPolicyImpl: policy }), true);
});

// The watcher releases a pending job as settled-clean through this path; a job
// it leaves pending is the one the automatic remediation round claims.
function release(t, repo, body) {
  const { rootDir, created } = fixture(t, { repo, body });
  const job = readFollowUpJob(created.jobPath);
  const released = stopTerminalPendingFollowUpJob({ rootDir, currentRevisionRef: HEAD, stoppedAt: AT,
    latest: { job, jobPath: created.jobPath }, loadPolicyImpl: policy });
  return { released, jobPath: created.jobPath };
}

test('disabled-merge repository: the pending job is kept for the remediation round', t => {
  const { released, jobPath } = release(t, DISABLED_REPO, COMMENT_WITH_FINDING);
  assert.equal(released, null);
  const persistedJob = readFollowUpJob(jobPath);
  assert.equal(persistedJob.status, 'pending');
  assert.equal(persistedJob.remediationPlan.currentRound, 0);
});

test('merge-authority repository: the review is released settled-clean', t => {
  const { released } = release(t, MERGE_REPO, COMMENT_WITH_FINDING);
  assert.equal(released?.job?.status, 'stopped');
  assert.equal(released.job.remediationPlan?.stop?.code, 'settled-clean');
});

test('zero-finding review in a disabled-merge repository is released settled-clean', t => {
  const { released } = release(t, DISABLED_REPO, COMMENT_ZERO);
  assert.equal(released?.job?.remediationPlan?.stop?.code, 'settled-clean');
});
