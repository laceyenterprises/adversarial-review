// ADVISORYSETTLE-02: when the gate settles on a posted re-review, the settled-review
// evidence the daemon captures findings from (head, version, verdict, blockers) must be
// that same re-review. Fixtures are synthetic (repo, PR, SHAs and review text); everything
// runs offline against a temp root.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

import { buildAdversarialGateSnapshot, pickAdversarialGateStatus, resolveSettledReviewVerdict } from '../src/adversarial-gate-status.mjs';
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
const CAPTURED_AT = '2026-01-01T00:10:05.000Z';

const finding = (title, file) => `- **${title}**\n  - **File:** \`${file}\`\n  - **Lines:** 3\n  - **Problem:** Synthetic advisory.\n`;
const review = (verdict, blocking, nonBlocking) => [
  '## Summary', 'Synthetic review.', '',
  '## Blocking issues', blocking, '',
  '## Non-blocking issues', nonBlocking, '',
  '## Verdict', verdict, '',
].join('\n');
const FIRST_PASS_BODY = review('Request changes', finding('Original defect', 'src/a.mjs'), '- None.');
const ADVISORY_BODY = review('Comment only', '- None.', finding('Rename helper', 'src/a.mjs') + finding('Add a doc line', 'docs/b.md'));
const EDITED_BODY = review('Comment only', '- None.', finding('Rename helper', 'src/a.mjs'));
const LIVE_BLOCKING_BODY = review('Request changes', finding('Live blocker', 'src/a.mjs'), '- None.');
const sha256 = text => createHash('sha256').update(text).digest('hex');

function capturePass(db, rootDir, { headSha, passKind, attemptNumber, body, capturedAt }) {
  const key = { repo, prNumber, attemptNumber, passKind };
  const pass = beginReviewerPass(rootDir, { ...key, reviewerClass: 'codex', headSha });
  updateReviewerPassBodyCapture(rootDir, { ...key, bodyMd: body, verdict: passKind === 'rereview' ? 'comment-only' : 'request-changes' });
  db.prepare("UPDATE reviewer_passes SET gh_comment_id=?, body_captured_at=? WHERE pass_id=?")
    .run(String(attemptNumber), capturedAt, pass.pass_id);
}

// Job J completed on H1 and requested a re-review; the row is on H2, which names the
// head change in `rereview_reason`; a first pass on H1 and a re-review on H2 are captured.
function fixture(t, {
  rowStatus = 'posted', postedAt = POSTED_AT, reReviewBody = ADVISORY_BODY, capturedAt = CAPTURED_AT,
} = {}) {
  const rootDir = mkdtempSync(join(tmpdir(), 'advisorysettle-02-'));
  const db = openReviewStateDb(rootDir);
  ensureReviewStateSchema(db);
  t.after(() => { db.close(); rmSync(rootDir, { recursive: true, force: true }); });
  db.prepare(`INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,pr_state,revision_ref,review_status,reviewer_head_sha,posted_at,rereview_reason)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(repo, prNumber, '2026-01-01', 'codex', 'open', H2, rowStatus, H2, postedAt,
    `post-fix-review: ${H1.slice(0, 12)}..${H2.slice(0, 12)}`);
  capturePass(db, rootDir, { headSha: H1, passKind: 'first-pass', attemptNumber: 1, body: FIRST_PASS_BODY, capturedAt: '2026-01-01T00:01:00.000Z' });
  if (reReviewBody) capturePass(db, rootDir, { headSha: H2, passKind: 'rereview', attemptNumber: 2, body: reReviewBody, capturedAt });
  const completedDir = join(rootDir, 'data', 'follow-up-jobs', 'completed');
  mkdirSync(completedDir, { recursive: true });
  writeFileSync(join(completedDir, `${followUpJobFilePrefix(repo, prNumber)}job-j.json`), `${JSON.stringify({
    jobId: 'job-j', repo, prNumber, status: 'completed', revisionRef: H1,
    createdAt: '2026-01-01T00:00:00.000Z', completedAt: REQUESTED_AT, reviewBody: FIRST_PASS_BODY,
    remediationPlan: { currentRound: 1, maxRounds: 2 },
    reReview: { requested: true, requestedAt: REQUESTED_AT, reason: 'Synthetic fix applied.' },
  }, null, 2)}\n`);
  return { rootDir, db, row: db.prepare('SELECT * FROM reviewed_prs WHERE repo=? AND pr_number=?').get(repo, prNumber) };
}

async function gateFor({ rootDir, row }, options = {}) {
  const snapshot = await buildAdversarialGateSnapshot(rootDir, {
    repo, prNumber, headSha: H2, reviewRow: row, includeSettledReview: true, ...options,
  });
  return { snapshot, decision: pickAdversarialGateStatus({ ...snapshot, env: {} }) };
}

const carryForward = ({ rootDir }) => assert.equal(writeReviewCarryForwardRecord(rootDir, {
  repo, prNumber, proof: { proven: true, reviewedHead: H2, currentHead: H3 },
  settledReview: { verdict: 'comment-only', blockingFindingCount: 0 },
}).written, true);

test('replay: a gate settled on a re-review carried to a newer head hands the daemon that re-review as its evidence', async t => {
  const fx = fixture(t);
  carryForward(fx);
  // The resolver alone cannot see the carry-forward: it reads the live head H3 as unreviewed. These
  // were the values the closer got before the change (verdict '', no evidence version).
  assert.deepEqual(
    (({ verdict, reviewedHeadSha, evidenceVersion }) => ({ verdict, reviewedHeadSha, evidenceVersion }))(
      resolveSettledReviewVerdict(fx.rootDir, { repo, prNumber, reviewRow: fx.row, currentHeadSha: H3 })),
    { verdict: '', reviewedHeadSha: H2, evidenceVersion: undefined },
  );
  const { snapshot, decision } = await gateFor(fx, { headSha: H3 });
  assert.equal(decision.reason, 'review-settled');
  const { settledReview } = snapshot;
  assert.equal(snapshot.reviewedHeadSha, H2);
  assert.equal(settledReview.reviewedHeadSha, H2);
  assert.equal(settledReview.verdict, 'comment-only');
  assert.equal(settledReview.remediationPending, false);
  assert.equal(settledReview.evidenceVersion, sha256(ADVISORY_BODY));
  assert.equal(settledReview.blockingFindingState, 'known');
  assert.equal(settledReview.blockingFindingCount, 0);
  assert.equal(settledReview.nonBlockingFindingCount, 2);

  assert.equal(captureReadyFindings({ rootDir: fx.rootDir, repo, prNumber, headSha: snapshot.reviewedHeadSha,
    version: settledReview.evidenceVersion, count: settledReview.nonBlockingFindingCount }), 2);
});

test('replay: the daemon captures the re-review it settled on and reaches the merge decision', async t => {
  const fx = fixture(t);
  const { snapshot, decision } = await gateFor(fx);
  assert.equal(decision.reason, 'review-settled');
  const { settledReview } = snapshot;
  assert.equal(snapshot.reviewedHeadSha, H2);
  assert.equal(settledReview.evidenceVersion, sha256(ADVISORY_BODY));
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
      headSha: snapshot.reviewedHeadSha, verdict: settledReview.verdict, refusalReviewVersion: settledReview.evidenceVersion,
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

test('regression: a re-review that has not posted yet stays pending and keeps unsettled evidence', async t => {
  for (const [label, overrides] of [
    ['row pending', { rowStatus: 'pending', postedAt: null, reReviewBody: null }],
    ['posted row without a capture', { reReviewBody: null }],
  ]) {
    const fx = fixture(t, overrides);
    if (label === 'posted row without a capture') carryForward(fx);
    const { snapshot, decision } = await gateFor(fx, { headSha: label === 'row pending' ? H2 : H3 });
    assert.equal(snapshot.postedReReview, null, label);
    assert.equal(decision.state, 'pending', label);
    assert.equal(decision.reason, 'rereview-queued', label);
    assert.notEqual(snapshot.settledReview.verdict, 'comment-only', label);
    assert.equal(snapshot.settledReview.evidenceVersion, undefined, label);
  }
});

test('regression: a re-review posted and captured before the request does not satisfy it (gate stays pending)', async t => {
  const fx = fixture(t, { postedAt: '2026-01-01T00:04:00.000Z', capturedAt: '2026-01-01T00:04:30.000Z' });
  carryForward(fx);
  for (const headSha of [H2, H3]) {
    const { snapshot, decision } = await gateFor(fx, { headSha });
    assert.equal(snapshot.postedReReview, null, headSha);
    assert.equal(decision.reason, 'rereview-queued', headSha);
  }
});

test('regression: a same-head edit of the posted review changes the version and forces re-capture', async t => {
  const fx = fixture(t);
  const first = (await gateFor(fx)).snapshot;
  const input = snapshot => ({ rootDir: fx.rootDir, repo, prNumber, headSha: snapshot.reviewedHeadSha,
    version: snapshot.settledReview.evidenceVersion, count: snapshot.settledReview.nonBlockingFindingCount });
  assert.equal(captureReadyFindings(input(first)), 2);

  fx.db.prepare("UPDATE reviewer_passes SET body_md=?, body_captured_at=? WHERE pass_kind='rereview' AND head_sha=?")
    .run(EDITED_BODY, '2026-01-01T00:20:00.000Z', H2);
  const edited = (await gateFor(fx)).snapshot;
  assert.equal(edited.reviewedHeadSha, H2);
  assert.equal(edited.settledReview.evidenceVersion, sha256(EDITED_BODY));
  assert.notEqual(edited.settledReview.evidenceVersion, first.settledReview.evidenceVersion);
  assert.equal(edited.settledReview.nonBlockingFindingCount, 1);
  // The stale version no longer matches the latest capture; the fresh one does.
  assert.throws(() => captureReadyFindings(input(first)), /findings-capture-not-current/);
  // Already-queued identical findings are not re-inserted; the capture itself must succeed.
  assert.doesNotThrow(() => captureReadyFindings(input(edited)));
});

test('regression: a posted Request-changes re-review keeps the blocking path with its own evidence', async t => {
  const blocking = review('Request changes', finding('Broken guard', 'src/a.mjs'), '- None.');
  const fx = fixture(t, { reReviewBody: blocking });
  const { snapshot, decision } = await gateFor(fx);
  assert.equal(decision.reason, 'blocking-review');
  assert.equal(snapshot.settledReview.verdict, 'request-changes');
  assert.equal(snapshot.settledReview.evidenceVersion, sha256(blocking));
});

test('an unresolved caller-supplied live review leaves settled evidence unknown', async t => {
  const { snapshot, decision } = await gateFor(fixture(t), { liveHeadReview: null });
  assert.equal(decision.state, 'pending');
  assert.equal(decision.reason, 'awaiting-ledger');
  assert.equal(snapshot.postedReReview.body, ADVISORY_BODY);
  assert.equal(snapshot.settledReview.verdict, '');
  assert.equal(snapshot.settledReview.evidenceVersion, undefined);
  assert.equal(snapshot.settledReview.blockingFindingState, 'unknown');
});

test('a caller-supplied live review keeps its blocking verdict and version', async t => {
  const { snapshot, decision } = await gateFor(fixture(t), {
    liveHeadReview: { resolved: true, bodies: [LIVE_BLOCKING_BODY] },
  });
  assert.equal(snapshot.postedReReview.body, ADVISORY_BODY);
  assert.equal(snapshot.settledReview.verdict, 'request-changes');
  assert.equal(decision.state, 'failure');
  assert.equal(decision.reason, 'blocking-review');
  assert.equal(snapshot.settledReview.evidenceVersion, sha256(LIVE_BLOCKING_BODY));
  assert.equal(snapshot.settledReview.blockingFindingCount, 1);
});

for (const liveReviewFound of [true, false]) {
  test(`cross-head withdrawal reconciliation preserves ${liveReviewFound ? 'the live blocking review' : 'missing-review evidence'}`, async t => {
    const fx = fixture(t);
    carryForward(fx);
    const responses = new Map([
      [`repos/${repo}/compare/${H2}...${H3}`, { status: 'ahead' }],
      [`repos/${repo}/pulls/${prNumber}/reviews?per_page=100`, liveReviewFound ? [{
        id: 2, commit_id: H2, state: 'CHANGES_REQUESTED', body: LIVE_BLOCKING_BODY,
        user: { login: 'lacey-codex-reviewer[bot]' },
      }] : []],
      [`repos/${repo}/issues/${prNumber}/comments?per_page=100`, []],
    ]);
    const { snapshot, decision } = await gateFor(fx, {
      headSha: H3,
      hammerWithdrawals: [{ headSha: H2 }],
      execFileImpl: async (file, [command, path]) => {
        assert.equal(file, 'gh');
        assert.equal(command, 'api');
        assert.ok(responses.has(path), path);
        return { stdout: JSON.stringify(responses.get(path)) };
      },
    });
    assert.equal(snapshot.postedReReview.body, ADVISORY_BODY);
    assert.equal(snapshot.reviewedHeadSha, H2);
    assert.equal(snapshot.reviewCurrency.current, liveReviewFound);
    const { settledReview } = snapshot;
    if (liveReviewFound) {
      assert.equal(decision.state, 'failure');
      assert.equal(decision.reason, 'blocking-review');
      assert.equal(settledReview.verdict, 'request-changes');
      assert.equal(settledReview.evidenceVersion, sha256(LIVE_BLOCKING_BODY));
      assert.equal(settledReview.blockingFindingCount, 1);
    } else {
      assert.equal(decision.reason, 'review-currency-unproven');
      assert.equal(settledReview.verdict, '');
      assert.equal(settledReview.evidenceVersion, undefined);
      assert.equal(settledReview.blockingFindingState, 'unknown');
    }
  });
}
