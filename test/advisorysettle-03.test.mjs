// ADVISORYSETTLE-03: the snapshot the closer acts on must carry the captured re-review's head and
// version. These tests drive the real closure orchestration (both snapshot builds, the live-review
// reconcile and `reviewState`) and the real daemon clean-merge attempt up to its findings capture.
// Fixtures are synthetic (repo, PR, SHAs and review text); everything runs offline against a temp root.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

import { maybeDispatchAmaClosureFor } from '../src/ama-closure-orchestration.mjs';
import { buildAdversarialGateSnapshot } from '../src/adversarial-gate-status.mjs';
import { runDaemonCleanMergeAttempt } from '../src/daemon-clean-merge.mjs';
import { DAEMON_MERGE_DISPOSITION } from '../src/ama/daemon-merge.mjs';
import { followUpJobFilePrefix } from '../src/follow-up-job-names.mjs';
import { openReviewStateDb, ensureReviewStateSchema } from '../src/review-state.mjs';
import { beginReviewerPass } from '../src/reviewer-pass-tokens.mjs';
import { updateReviewerPassBodyCapture } from '../src/review-body-capture.mjs';

const repo = 'sample/service';
const prNumber = 41;
const H1 = 'a'.repeat(40);
const H2 = 'b'.repeat(40);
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
const FIRST_PASS_BODY = review('Comment only', '- None.', finding('First-pass advisory', 'src/a.mjs'));
const REREVIEW_BODY = review('Comment only', '- None.', finding('Rename helper', 'src/a.mjs') + finding('Add a doc line', 'docs/b.md'));
// GitHub serves the posted body with CRLF line endings; the capture stored it LF-normalized.
const GITHUB_REREVIEW_BODY = REREVIEW_BODY.replace(/\n/g, '\r\n');
const LIVE_BLOCKING_BODY = review('Request changes', finding('Live blocker', 'src/a.mjs'), '- None.');
const sha256 = text => createHash('sha256').update(text).digest('hex');
const silent = { log() {}, info() {}, warn() {}, error() {} };

function capturePass(db, rootDir, { headSha, passKind, attemptNumber, body, capturedAt }) {
  const key = { repo, prNumber, attemptNumber, passKind };
  const pass = beginReviewerPass(rootDir, { ...key, reviewerClass: 'codex', headSha });
  updateReviewerPassBodyCapture(rootDir, { ...key, bodyMd: body, verdict: 'comment-only' });
  db.prepare('UPDATE reviewer_passes SET gh_comment_id=?, body_captured_at=? WHERE pass_id=?')
    .run(String(attemptNumber), capturedAt, pass.pass_id);
}

// A first pass on H1 (non-blocking findings), a completed job on H1 that requested a re-review, and a
// posted re-review on H2 captured after the request. The row is on H2.
function fixture(t, { rowStatus = 'posted', reReviewBody = REREVIEW_BODY, capturedAt = CAPTURED_AT } = {}) {
  const rootDir = mkdtempSync(join(tmpdir(), 'advisorysettle-03-'));
  const db = openReviewStateDb(rootDir);
  ensureReviewStateSchema(db);
  t.after(() => { db.close(); rmSync(rootDir, { recursive: true, force: true }); });
  db.prepare(`INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,pr_state,revision_ref,review_status,reviewer_head_sha,posted_at,rereview_reason)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(repo, prNumber, '2026-01-01', 'codex', 'open', H2, rowStatus, H2,
    rowStatus === 'posted' ? POSTED_AT : null, `post-fix-review: ${H1.slice(0, 12)}..${H2.slice(0, 12)}`);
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

const cfg = {
  enabled: true, workerClass: 'hammer', mergeMethod: 'squash', autonomousMergeExecutionEnabled: true,
  strictMode: true, strictNonBlockingRemediation: false,
  eligibility: { riskClasses: ['low', 'medium'], highRiskRequiresTwoKey: false },
  branchProtection: { required: false },
};

// Drives the closure orchestration for the PR; the daemon attempt it reaches is the real one.
async function driveClosure(fx, { liveReads, warnings = [] }) {
  const daemon = { calls: [], results: [] };
  const logger = { ...silent, warn: message => warnings.push(String(message)) };
  const candidate = { repoPath: repo, headSha: H2, baseBranch: 'main', riskClass: 'low', prAuthor: 'codex-worker-bot',
    title: 'Synthetic change', prState: 'open', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', isDraft: false,
    labels: [], statusCheckRollup: [{ __typename: 'CheckRun', name: 'unit', status: 'COMPLETED', conclusion: 'SUCCESS' }],
    branchProtection: { requiredContexts: [] } };
  const result = await maybeDispatchAmaClosureFor({
    rootDir: fx.rootDir, repoPath: repo, prNumber, candidate, reviewStateRow: fx.row, dispatchJob: {},
    currentRevisionRef: H2, labelNames: [], logger, env: { HQ_ROOT: fx.rootDir },
    loadConfigImpl: () => ({ getMergeAuthorityConfig: () => cfg, get: (_key, fallback) => fallback }),
    resolveAmaHammerDispatchModeImpl: () => 'inline',
    fetchLatestHeadReviewBodiesImpl: async (_repo, _pr, head) => {
      liveReads.push(head);
      const read = liveReads.responder(head);
      if (read instanceof Error) throw read;
      return read;
    },
    liveReviewRetryDelaysMs: [],
    resolveHeadCloserCommitSuppressionImpl: async () => ({ suppressed: false, reason: 'not-closer-commit' }),
    fetchMergedProtectiveDependentsImpl: async () => [],
    requestEligibleHammerWakeImpl: () => ({ requested: false }),
    runDaemonCleanMergeAttemptImpl: async args => {
      daemon.calls.push(args);
      const outcome = await runDaemonCleanMergeAttempt({
        ...args,
        candidate: { ...args.candidate, baseBranch: 'main' },
        fetchCiCostImpl: async ({ headSha }) => ({ headSha, ok: true }),
        fetchRollupImpl: async () => ({ state: 'OPEN', title: '', headRefOid: H2, labels: [], mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN', checks: [{ name: 'unit', conclusion: 'SUCCESS' }] }),
        acquireMergeLeaseImpl: () => ({ acquired: true, lease: { repo, base: 'main', leaseId: 'lease-41', holderPr: prNumber,
          holderHead: H2, acquiredAt: '2026-01-01T00:11:00.000Z' } }),
        releaseMergeLeaseImpl: () => {},
        readBuildCompletionSignalForPrImpl: () => ({ ok: true, row: { launch_request_id: 'lrq-synthetic', worker_class: 'codex', head_sha: H2 } }),
        guardStackedBaseImpl: async () => null,
        execGhWithRetryImpl: async ({ execFileImpl, args: ghArgs }) => execFileImpl('gh', ghArgs),
        execFileImpl: async () => ({ stdout: '', stderr: '' }),
      });
      daemon.results.push(outcome);
      return outcome;
    },
  });
  return { result, daemon };
}

const liveReads = responder => Object.assign([], { responder });
const pendingFindings = fx => fx.db.prepare('SELECT count(*) n FROM finding_backlog WHERE outcome IS NULL').get().n;

test('replay: the closer hands the daemon the captured re-review identity, so the findings capture proceeds', async t => {
  const fx = fixture(t);
  const warnings = [];
  const reads = liveReads(() => [GITHUB_REREVIEW_BODY]);
  const { result, daemon } = await driveClosure(fx, { liveReads: reads, warnings });
  assert.equal(daemon.calls.length, 1, `the daemon attempt was reached: ${JSON.stringify(result)}`);
  const { reviewState, gateSnapshot } = daemon.calls[0];
  assert.ok(reads.includes(H2), 'the live review is read on the settled head');
  assert.equal(reviewState.verdict, 'comment-only');
  assert.equal(reviewState.headSha, H2);
  // ADVISORYSETTLE-04: the capture resolves its identity from the captured pass, so the review-state
  // version is the digest of the live body the verdict came from (CRLF as served), not a capture digest.
  assert.equal(reviewState.refusalReviewVersion, sha256(GITHUB_REREVIEW_BODY));
  assert.equal(gateSnapshot.settledReview.evidenceVersion, sha256(GITHUB_REREVIEW_BODY));
  assert.equal(reviewState.nonBlockingFindingCount, 2);
  assert.deepEqual(warnings.filter(message => /findings-capture/.test(message)), []);
  assert.equal(daemon.results[0].disposition, DAEMON_MERGE_DISPOSITION.MERGED);
  assert.equal(pendingFindings(fx), 2);
});

test('replay: the same-line-ending live body takes the same single path', async t => {
  const fx = fixture(t);
  const { daemon } = await driveClosure(fx, { liveReads: liveReads(() => [REREVIEW_BODY]) });
  assert.equal(daemon.calls[0].reviewState.refusalReviewVersion, sha256(REREVIEW_BODY));
  assert.equal(daemon.results[0].disposition, DAEMON_MERGE_DISPOSITION.MERGED);
  assert.equal(pendingFindings(fx), 2);
});

test('a live Request changes newer than the captured re-review still blocks', async t => {
  const fx = fixture(t);
  const warnings = [];
  // Newest first: the blocking review landed after the re-review the gate settled on.
  const { result, daemon } = await driveClosure(fx, { warnings,
    liveReads: liveReads(() => [LIVE_BLOCKING_BODY, GITHUB_REREVIEW_BODY]) });
  assert.notEqual(result.reason, 'daemon-merged');
  assert.equal(daemon.calls.length, 0, 'the blocking live review stops closure before the daemon attempt');
  assert.equal(pendingFindings(fx), 0);
});

test('a failed live lookup still fails closed', async t => {
  const fx = fixture(t);
  const { result, daemon } = await driveClosure(fx, { liveReads: liveReads(() => new Error('synthetic lookup failure')) });
  assert.notEqual(result.reason, 'daemon-merged');
  assert.equal(daemon.calls.length, 0, 'an unresolved live lookup stops closure before the daemon attempt');
  assert.equal(pendingFindings(fx), 0);
});

test('no verdict-bearing live review on the head still fails closed', async t => {
  const fx = fixture(t);
  const { result, daemon } = await driveClosure(fx, { liveReads: liveReads(() => []) });
  assert.notEqual(result.reason, 'daemon-merged');
  assert.equal(daemon.calls.length, 0, 'no live verdict stops closure before the daemon attempt');
  assert.equal(pendingFindings(fx), 0);
});

test('a re-review that is not captured yet defers and captures nothing', async t => {
  const fx = fixture(t, { reReviewBody: null });
  const { result, daemon } = await driveClosure(fx, { liveReads: liveReads(() => [GITHUB_REREVIEW_BODY]) });
  assert.notEqual(result.reason, 'daemon-merged');
  assert.equal(daemon.calls.length, 0, 'an uncaptured re-review keeps closure waiting on the review');
  assert.equal(pendingFindings(fx), 0);
});

test('a live clean review that is not the captured re-review keeps its own identity and the capture defers', async t => {
  const fx = fixture(t);
  const warnings = [];
  const newerClean = review('Comment only', '- None.', finding('Different advisory', 'src/c.mjs'));
  const { daemon } = await driveClosure(fx, { warnings, liveReads: liveReads(() => [newerClean]) });
  const [call] = daemon.calls;
  assert.equal(call.reviewState.verdict, 'comment-only');
  assert.equal(call.reviewState.refusalReviewVersion, sha256(newerClean));
  assert.equal(daemon.results[0].reason, 'findings-capture-pending');
  assert.ok(warnings.some(message => /findings-capture-not-current/.test(message)));
  assert.equal(pendingFindings(fx), 0);
});

test('the gate snapshot keeps the live verdict and blockers while taking the captured identity', async t => {
  const fx = fixture(t);
  const snapshot = await buildAdversarialGateSnapshot(fx.rootDir, {
    repo, prNumber, headSha: H2, reviewRow: fx.row, includeSettledReview: true,
    liveHeadReview: { resolved: true, bodies: [GITHUB_REREVIEW_BODY] },
  });
  const { settledReview } = snapshot;
  assert.equal(snapshot.reviewedHeadSha, H2);
  assert.equal(settledReview.reviewedHeadSha, H2);
  // ADVISORYSETTLE-04: the digest of the live body the verdict came from; the capture's identity is
  // resolved from the captured pass at capture time.
  assert.equal(settledReview.evidenceVersion, sha256(GITHUB_REREVIEW_BODY));
  assert.equal(settledReview.verdict, 'comment-only');
  assert.equal(settledReview.remediationPending, false);
  assert.equal(settledReview.nonBlockingFindingCount, 2);
});
