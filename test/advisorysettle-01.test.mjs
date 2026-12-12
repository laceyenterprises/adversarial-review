// ADVISORYSETTLE-01: a settled advisory re-review that posts after a completed
// remediation job requested it must settle the gate, so the daemon can capture
// its non-blocking findings and merge. Fixtures are synthetic (repo, PR, SHAs
// and review text); everything runs offline against a temp root.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

import { buildAdversarialGateSnapshot, pickAdversarialGateStatus } from '../src/adversarial-gate-status.mjs';
import { captureReadyFindings } from '../src/findings-backlog.mjs';
import { runDaemonCleanMergeAttempt } from '../src/daemon-clean-merge.mjs';
import { DAEMON_MERGE_DISPOSITION } from '../src/ama/daemon-merge.mjs';
import { followUpJobFilePrefix } from '../src/follow-up-job-names.mjs';
import { openReviewStateDb, ensureReviewStateSchema } from '../src/review-state.mjs';
import { beginReviewerPass } from '../src/reviewer-pass-tokens.mjs';
import { updateReviewerPassBodyCapture } from '../src/review-body-capture.mjs';
import { writeReviewCarryForwardRecord } from '../src/review-carry-forward.mjs';

const repo = 'sample/service';
const prNumber = 41;
const H1 = 'a'.repeat(40);
const H2 = 'b'.repeat(40);
const H3 = 'c'.repeat(40);
const REQUESTED_AT = '2026-01-01T00:05:00.000Z';
const POSTED_AT = '2026-01-01T00:10:00.000Z';

const finding = (title, file) => `- **${title}**\n  - **File:** \`${file}\`\n  - **Lines:** 3\n  - **Problem:** Synthetic advisory.\n`;
const ADVISORY_BODY = [
  '## Summary', 'Synthetic re-review.', '',
  '## Blocking issues', '- None.', '',
  '## Non-blocking issues', finding('Rename helper', 'src/a.mjs') + finding('Add a doc line', 'docs/b.md'),
  '## Verdict', 'Comment only', '',
].join('\n');
const BLOCKING_BODY = [
  '## Summary', 'Synthetic re-review.', '',
  '## Blocking issues', finding('Broken guard', 'src/a.mjs'),
  '## Non-blocking issues', '- None.', '',
  '## Verdict', 'Request changes', '',
].join('\n');
const OLD_REQUEST_CHANGES = BLOCKING_BODY.replace('Broken guard', 'Original defect');

function fixture(t, {
  rowHead = H2, rowStatus = 'posted', postedAt = POSTED_AT, passBody = ADVISORY_BODY,
  capturedAt = '2026-01-01T00:10:05.000Z',
  jobOverrides = {},
} = {}) {
  const rootDir = mkdtempSync(join(tmpdir(), 'advisorysettle-01-'));
  const db = openReviewStateDb(rootDir);
  ensureReviewStateSchema(db);
  t.after(() => { db.close(); rmSync(rootDir, { recursive: true, force: true }); });
  db.prepare(`INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,pr_state,revision_ref,review_status,reviewer_head_sha,posted_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(repo, prNumber, '2026-01-01', 'codex', 'open', rowHead, rowStatus, rowHead, postedAt);
  if (passBody) {
    const key = { repo, prNumber, attemptNumber: 1, passKind: 'rereview' };
    const pass = beginReviewerPass(rootDir, { ...key, reviewerClass: 'codex', headSha: rowHead });
    updateReviewerPassBodyCapture(rootDir, { ...key, bodyMd: passBody, verdict: 'comment-only' });
    db.prepare("UPDATE reviewer_passes SET gh_comment_id='1', body_captured_at=? WHERE pass_id=?").run(capturedAt, pass.pass_id);
  }
  // Job J: the Request-changes review on H1 was remediated; the re-review it asked for is the request.
  const completedDir = join(rootDir, 'data', 'follow-up-jobs', 'completed');
  mkdirSync(completedDir, { recursive: true });
  writeFileSync(join(completedDir, `${followUpJobFilePrefix(repo, prNumber)}job-j.json`), `${JSON.stringify({
    jobId: 'job-j', repo, prNumber, status: 'completed', revisionRef: H1,
    createdAt: '2026-01-01T00:00:00.000Z', completedAt: REQUESTED_AT,
    reviewBody: OLD_REQUEST_CHANGES,
    remediationPlan: { currentRound: 1, maxRounds: 2 },
    reReview: { requested: true, requestedAt: REQUESTED_AT, reason: 'Synthetic fix applied.' },
    ...jobOverrides,
  }, null, 2)}\n`);
  return { rootDir, db, row: db.prepare('SELECT * FROM reviewed_prs WHERE repo=? AND pr_number=?').get(repo, prNumber) };
}

async function gateFor({ rootDir, row }, { headSha = H2, includeSettledReview = true } = {}) {
  const snapshot = await buildAdversarialGateSnapshot(rootDir, { repo, prNumber, headSha, reviewRow: row, includeSettledReview });
  return { snapshot, decision: pickAdversarialGateStatus({ ...snapshot, env: {} }) };
}

const sha256 = text => createHash('sha256').update(text).digest('hex');

test('replay: a posted Comment-only re-review with advisories settles the gate and its findings are captured', async t => {
  const fx = fixture(t);
  const { snapshot, decision } = await gateFor(fx);
  // Fails on current main: the latest job is still J (completed, requested), so this was `rereview-queued`.
  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'review-settled');
  assert.equal(snapshot.settledReview.remediationPending, false);
  assert.equal(snapshot.settledReview.evidenceVersion, sha256(ADVISORY_BODY));
  assert.equal(snapshot.settledReview.nonBlockingFindingCount, 2);

  assert.equal(captureReadyFindings({ rootDir: fx.rootDir, repo, prNumber, headSha: H2,
    version: snapshot.settledReview.evidenceVersion, count: snapshot.settledReview.nonBlockingFindingCount }), 2);
  assert.equal(fx.db.prepare('SELECT count(*) n FROM finding_backlog WHERE outcome IS NULL').get().n, 2);
});

test('replay: the gate settles without the settled-review resolver (status-publish path)', async t => {
  const fx = fixture(t);
  const { decision } = await gateFor(fx, { includeSettledReview: false });
  assert.equal(decision.reason, 'review-settled');
});

test('regression: the gate uses a posted advisory carried forward from the reviewed head', async t => {
  const fx = fixture(t);
  const { written } = writeReviewCarryForwardRecord(fx.rootDir, {
    repo, prNumber, proof: { proven: true, reviewedHead: H2, currentHead: H3 },
    settledReview: { verdict: 'comment-only', blockingFindingCount: 0 },
  });
  assert.equal(written, true);
  const { snapshot, decision } = await gateFor(fx, { headSha: H3, includeSettledReview: false });
  assert.deepEqual(snapshot.postedReReview, { body: ADVISORY_BODY, headSha: H2 });
  assert.equal(decision.reason, 'review-settled');
});

test('regression: only verified rebase currency carries the posted advisory to a newer head', async t => {
  const { snapshot } = await gateFor(fixture(t), { headSha: H3, includeSettledReview: false });
  const decide = proof => pickAdversarialGateStatus({
    ...snapshot, env: {}, headSha: H3,
    reviewCurrency: { reviewedHead: H2, currentHead: H3, current: true, proof },
  });
  assert.equal(decide('reviewed-rebase-replay').reason, 'review-settled');
  assert.equal(decide('ancestor').reason, 'stale-review-head');
});

test('regression: a body from a different head cannot fulfill the request', async t => {
  const { snapshot } = await gateFor(fixture(t, { passBody: null }), { includeSettledReview: false });
  const inputs = { ...snapshot, env: {}, postedReReview: { body: ADVISORY_BODY, headSha: H1 } };
  assert.equal(pickAdversarialGateStatus(inputs).reason, 'rereview-queued');
  const reviewRow = { ...inputs.reviewRow, review_body: BLOCKING_BODY };
  assert.equal(pickAdversarialGateStatus({ ...inputs, reviewRow }).reason, 'blocking-review');
});

test('regression: a posted row cannot reuse a capture that predates the request', async t => {
  const fx = fixture(t, { capturedAt: '2026-01-01T00:04:00.000Z' });
  beginReviewerPass(fx.rootDir, {
    repo, prNumber, attemptNumber: 2, passKind: 'rereview', reviewerClass: 'codex', headSha: H2,
  });
  const { snapshot, decision } = await gateFor(fx, { includeSettledReview: false });
  assert.equal(snapshot.postedReReview, null);
  assert.equal(decision.reason, 'rereview-queued');
});

test('regression: status publishing classifies waiver findings from the posted re-review', async t => {
  const fx = fixture(t, { passBody: BLOCKING_BODY.replace('Broken guard', '[ci-cost-guard] Waiver required') });
  const { decision } = await gateFor(fx, { includeSettledReview: false });
  assert.equal(decision.state, 'failure');
  assert.equal(decision.reason, 'operator-label-required:ci-cost-approved');
  assert.equal(decision.operatorDecisionRequired, true);
  assert.deepEqual(decision.operatorLabelGates, [{
    check: 'ci-cost-guard', label: 'ci-cost-approved', reason: 'operator-label-required:ci-cost-approved',
  }]);
});

// Composition check: the daemon is handed the real post-change snapshot. (The daemon
// reads no gate decision itself, so this passes on main as well; the gate tests above
// are the ones that fail there.)
test('replay: the daemon captures the advisories instead of deferring findings-capture-pending', async t => {
  const fx = fixture(t);
  const { snapshot } = await gateFor(fx);
  const { settledReview } = snapshot;
  let merges = 0;
  const result = await runDaemonCleanMergeAttempt({
    rootDir: fx.rootDir,
    cfg: { mergeMethod: 'squash', autonomousMergeExecutionEnabled: true, strictMode: true, strictNonBlockingRemediation: false },
    repoPath: repo, prNumber, currentPrHeadSha: H2,
    candidate: { title: 'Synthetic change', baseBranch: 'main', headSha: H2, statusCheckRollup: [], mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN', prState: 'open', labels: [], branchProtection: { requiredContexts: ['agent-os/adversarial-gate'] } },
    gateSnapshot: snapshot,
    mergeabilityForGate: { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
    reviewState: {
      headSha: H2, verdict: settledReview.verdict, refusalReviewVersion: settledReview.evidenceVersion,
      blockingFindingCount: 0, blockingFindingState: 'known',
      nonBlockingFindingCount: settledReview.nonBlockingFindingCount, nonBlockingFindingState: 'known',
    },
    reviewStateRow: { reviewer: 'codex' },
    fetchCiCostImpl: async ({ headSha }) => ({ headSha, ok: true }),
    fetchRollupImpl: async () => ({ state: 'OPEN', title: '', headRefOid: H2, labels: [], mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN', checks: [{ name: 'unit', conclusion: 'SUCCESS' }] }),
    acquireMergeLeaseImpl: () => ({ acquired: true, lease: { repo, base: 'main', leaseId: 'lease-41', holderPr: prNumber,
      holderHead: H2, acquiredAt: '2026-01-01T00:11:00.000Z' } }),
    releaseMergeLeaseImpl: () => {},
    readBuildCompletionSignalForPrImpl: () => ({ ok: true, row: { launch_request_id: 'lrq-synthetic', worker_class: 'codex', head_sha: H2 } }),
    guardStackedBaseImpl: async () => null,
    execGhWithRetryImpl: async ({ execFileImpl, args }) => execFileImpl('gh', args),
    execFileImpl: async () => { merges += 1; return { stdout: '', stderr: '' }; },
    logger: { warn() {}, log() {} },
    env: { HQ_ROOT: fx.rootDir },
  });
  assert.notEqual(result.reason, 'findings-capture-pending');
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
  assert.ok(merges >= 1);
  assert.equal(fx.db.prepare('SELECT count(*) n FROM finding_backlog WHERE outcome IS NULL').get().n, 2);
});

test('regression: a re-review that has not posted yet stays rereview-queued', async t => {
  for (const [label, overrides] of [
    ['row pending', { rowStatus: 'pending', postedAt: null, passBody: null }],
    ['posted before the request', { postedAt: '2026-01-01T00:04:00.000Z' }],
    ['no posting receipt', { postedAt: null }],
  ]) {
    const fx = fixture(t, overrides);
    const { decision } = await gateFor(fx);
    assert.equal(decision.state, 'pending', label);
    assert.equal(decision.reason, 'rereview-queued', label);
  }
});

test('regression: a job with no request timestamp cannot be fulfilled by an undated posting', async t => {
  const fx = fixture(t, { jobOverrides: { completedAt: undefined, reReview: { requested: true } } });
  const { decision } = await gateFor(fx);
  assert.equal(decision.reason, 'rereview-queued');
});

test('regression: a re-review posted on a different head does not settle the current head', async t => {
  const fx = fixture(t, { rowHead: H1 });
  const { decision } = await gateFor(fx, { headSha: H2 });
  assert.notEqual(decision.reason, 'review-settled');
  assert.equal(decision.state, 'pending');
});

test('regression: a posted Request-changes re-review takes the blocking path', async t => {
  const fx = fixture(t, { passBody: BLOCKING_BODY });
  const { decision, snapshot } = await gateFor(fx);
  assert.equal(decision.state, 'failure');
  assert.equal(decision.reason, 'blocking-review');
  assert.notEqual(snapshot.settledReview.verdict, 'comment-only');
});

test('regression: a posted re-review whose body is unavailable fails closed to rereview-queued', async t => {
  const fx = fixture(t, { passBody: null });
  const { decision } = await gateFor(fx);
  assert.equal(decision.reason, 'rereview-queued');
});

test('regression: the zero-finding clean path is unchanged', () => {
  const cleanBody = ADVISORY_BODY.replace(finding('Rename helper', 'src/a.mjs') + finding('Add a doc line', 'docs/b.md'), '- None.');
  const decision = pickAdversarialGateStatus({
    headSha: H2,
    reviewRow: { repo, pr_number: prNumber, review_status: 'posted', reviewer_head_sha: H2, posted_at: POSTED_AT },
    latestJob: {
      jobId: 'job-clean', repo, prNumber, status: 'stopped', revisionRef: H2, reviewBody: cleanBody,
      remediationPlan: { currentRound: 1, maxRounds: 1, stop: { code: 'no-remediation-required' } },
      reReview: { requested: false },
    },
    env: {},
  });
  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'review-settled');
});
