// ADVISORYSETTLE-05: the GitHub adapter replaces secret-shaped spans in every string it emits with the
// literal `[REDACTED]`, so a live review body can reach the gate redacted while the captured pass holds
// the original text. These tests drive the real closure orchestration and the real daemon clean-merge
// attempt through `captureReadyFindings`, with the live review served by the adapter's `pr-reviews`
// read (the real `fetchReviewBodiesForHead` adapter branch runs; a `gh api` read is an unexpected call).
// Fixtures are synthetic (repo, PR, SHAs, logins and review text); everything runs offline on a temp root.
// The secret-shaped span is an obviously fake placeholder, and the test redacts it by literal
// replacement: the adapter's own patterns are deliberately not reproduced here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

import { maybeDispatchAmaClosureFor } from '../src/ama-closure-orchestration.mjs';
import { runDaemonCleanMergeAttempt } from '../src/daemon-clean-merge.mjs';
import { resolveFindingsCaptureIdentity } from '../src/findings-backlog.mjs';
import { fetchReviewBodiesForHead } from '../src/github-api.mjs';
import { DAEMON_MERGE_DISPOSITION } from '../src/ama/daemon-merge.mjs';
import { openReviewStateDb, ensureReviewStateSchema } from '../src/review-state.mjs';
import { beginReviewerPass } from '../src/reviewer-pass-tokens.mjs';
import { updateReviewerPassBodyCapture } from '../src/review-body-capture.mjs';

// A repository of the configured home owner: a foreign owner routes the adapter read through a
// broker-minted owner token, which an offline test cannot mint.
const homeOwner = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8')).org;
const repo = `${homeOwner}/sample-service`;
const prNumber = 41;
const H2 = 'b'.repeat(40);
const POSTED_AT = '2026-01-01T00:10:00.000Z';
const CAPTURED_AT = '2026-01-01T00:10:05.000Z';
const X_LOGIN = 'lacey-claude-reviewer[bot]';
const ADAPTER_BIN = '/synthetic/github-adapter';
const MARKER = '[REDACTED]';
// Shaped so the adapter's GitHub-token pattern would match it, and nothing like a real credential.
const SPAN = 'github_pat_placeholder';
const OTHER_SPAN = 'github_pat_example';

const finding = (title, file, problem = 'Synthetic advisory.') =>
  `- **${title}**\n  - **File:** \`${file}\`\n  - **Lines:** 3\n  - **Problem:** ${problem}\n`;
const review = (summary, verdict, blocking, nonBlocking) => [
  '## Summary', summary, '',
  '## Blocking issues', blocking, '',
  '## Non-blocking issues', nonBlocking, '',
  '## Verdict', verdict, '',
].join('\n');
const commentBody = (summary, problem) => review(summary, 'Comment only', '- None.',
  finding('Rename helper', 'src/a.mjs', problem) + finding('Add a doc line', 'docs/b.md'));
// The captured pass holds the original spans; the adapter serves each replaced by the marker.
const CAPTURED_BODY = commentBody(`Synthetic review. The fixture names ${SPAN} in a comment.`,
  `The example string ${OTHER_SPAN} is unused.`);
const redact = (text, spans = [SPAN, OTHER_SPAN]) => spans.reduce((out, span) => out.split(span).join(MARKER), text);
const sha256 = text => createHash('sha256').update(text).digest('hex');
const silent = { log() {}, info() {}, warn() {}, error() {} };

function seed(t, { capturedBody = CAPTURED_BODY } = {}) {
  const rootDir = mkdtempSync(join(tmpdir(), 'advisorysettle-05-'));
  const db = openReviewStateDb(rootDir);
  ensureReviewStateSchema(db);
  t.after(() => { db.close(); rmSync(rootDir, { recursive: true, force: true }); });
  db.prepare(`INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,pr_state,revision_ref,review_status,reviewer_head_sha,posted_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(repo, prNumber, '2026-01-01', 'claude', 'open', H2, 'posted', H2, POSTED_AT);
  const key = { repo, prNumber, attemptNumber: 1, passKind: 'first-pass' };
  const pass = beginReviewerPass(rootDir, { ...key, reviewerClass: 'claude', headSha: H2 });
  updateReviewerPassBodyCapture(rootDir, { ...key, bodyMd: capturedBody, verdict: 'comment-only' });
  db.prepare('UPDATE reviewer_passes SET gh_comment_id=?, body_captured_at=? WHERE pass_id=?').run('1', CAPTURED_AT, pass.pass_id);
  const row = db.prepare('SELECT * FROM reviewed_prs WHERE repo=? AND pr_number=?').get(repo, prNumber);
  return { rootDir, db, row };
}

const adapterReview = (body, { state = 'COMMENTED', submittedAt = POSTED_AT } = {}) => ({
  author: { login: X_LOGIN }, body, state, submittedAt, commitId: H2 });

// The adapter's `pr-reviews` read serves the reviews; a `gh api` read means the adapter branch did not.
function adapterStub(reviews) {
  const calls = [];
  const execFileImpl = async (file, args) => {
    calls.push([file, ...args].join(' '));
    if (file === ADAPTER_BIN && args[0] === 'pr-reviews') {
      return { stdout: JSON.stringify({ ok: true, complete: true, reviews }), stderr: '' };
    }
    throw new Error(`unexpected read: ${file} ${args.join(' ')}`);
  };
  return { execFileImpl, calls };
}

const cfg = {
  enabled: true, workerClass: 'hammer', mergeMethod: 'squash', autonomousMergeExecutionEnabled: true,
  strictMode: true, strictNonBlockingRemediation: false,
  eligibility: { riskClasses: ['low', 'medium'], highRiskRequiresTwoKey: false },
  branchProtection: { required: false },
};

async function driveClosure(fx, reviews) {
  const daemon = { calls: [], results: [] };
  const warnings = [];
  const adapter = adapterStub(reviews);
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
    fetchLatestHeadReviewBodiesImpl: (repoPath, pr, head, options = {}) => fetchReviewBodiesForHead(
      adapter.execFileImpl, repoPath, pr, head, { ...options, env: { GHA_ADAPTER_BIN: ADAPTER_BIN } }),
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
  return { result, daemon, warnings, adapterCalls: adapter.calls };
}

const pendingFindings = fx => fx.db.prepare('SELECT count(*) n FROM finding_backlog WHERE outcome IS NULL').get().n;
const captureWarnings = warnings => warnings.filter(message => /findings-capture/.test(message));
const prefix = text => sha256(text).slice(0, 8);

async function expectCaptured(fx, liveBody) {
  const { result, daemon, warnings, adapterCalls } = await driveClosure(fx, [adapterReview(liveBody)]);
  assert.ok(adapterCalls.length > 0 && adapterCalls.every(call => call.startsWith(`${ADAPTER_BIN} pr-reviews`)),
    `the adapter served the live review: ${JSON.stringify(adapterCalls)}`);
  assert.equal(daemon.calls.length, 1, `the daemon attempt was reached: ${JSON.stringify(result)}`);
  assert.deepEqual(captureWarnings(warnings), []);
  assert.equal(daemon.results[0].disposition, DAEMON_MERGE_DISPOSITION.MERGED);
  assert.equal(pendingFindings(fx), 2);
}

async function expectVersionMismatch(fx, liveBody, capturedBody = CAPTURED_BODY) {
  const { daemon, warnings } = await driveClosure(fx, [adapterReview(liveBody)]);
  assert.equal(daemon.calls.length, 1);
  assert.equal(daemon.results[0].reason, 'findings-capture-pending');
  assert.deepEqual(captureWarnings(warnings), [`[findings-backlog] capture deferred: findings-capture-not-current: version-mismatch `
    + `(expected head bbbbbbbb version ${prefix(liveBody)}; found head bbbbbbbb version ${prefix(capturedBody)})`]);
  assert.equal(pendingFindings(fx), 0);
}

// Reproduction: on main each of the first two tests deferred with version-mismatch on every tick.
test('a live body with one span redacted by the adapter is the captured pass and captures', async t => {
  await expectCaptured(seed(t), redact(CAPTURED_BODY, [SPAN]));
});

test('two redactions on one live body capture', async t => {
  const live = redact(CAPTURED_BODY);
  assert.equal(live.split(MARKER).length - 1, 2);
  await expectCaptured(seed(t), live);
});

test('a redacted live body served with CRLF line endings captures', async t => {
  await expectCaptured(seed(t), redact(CAPTURED_BODY).replace(/\n/g, '\r\n'));
});

test('a redaction plus a real edit elsewhere still refuses version-mismatch', async t => {
  await expectVersionMismatch(seed(t), redact(CAPTURED_BODY).replace('Rename helper', 'Rename the helper'));
});

// ADVISORYSETTLE-06 lets a marker span inner spaces and tabs; a line break is still refused.
test('a [REDACTED] that would stand for a span crossing a line break refuses', async t => {
  await expectVersionMismatch(seed(t), CAPTURED_BODY.replace(`${SPAN} in a comment.\n`, MARKER));
});

test('a [REDACTED] that would stand for an empty span refuses', async t => {
  await expectVersionMismatch(seed(t), CAPTURED_BODY.replace('Synthetic review.', `Synthetic ${MARKER}review.`));
});

test('a capture holding a literal [REDACTED] the live body does not carry refuses', async t => {
  const captured = CAPTURED_BODY.replace(SPAN, MARKER);
  await expectVersionMismatch(seed(t, { capturedBody: captured }), CAPTURED_BODY, captured);
});

test('a newer redacted live Request changes still blocks before the daemon attempt', async t => {
  const fx = seed(t);
  const blocking = review(`The fixture names ${MARKER} in a comment.`, 'Request changes',
    finding('Live blocker', 'src/a.mjs'), '- None.');
  const { result, daemon } = await driveClosure(fx, [
    adapterReview(redact(CAPTURED_BODY)),
    adapterReview(blocking, { state: 'CHANGES_REQUESTED', submittedAt: '2026-01-01T00:30:00Z' }),
  ]);
  assert.notEqual(result.reason, 'daemon-merged');
  assert.equal(daemon.calls.length, 0);
  assert.equal(pendingFindings(fx), 0);
});

// Matching rules, at the resolver. The identity is always the capture's head and digest.
test('resolveFindingsCaptureIdentity matches markers anchored, in order, over non-empty single-line spans', t => {
  const fx = seed(t);
  const setCapture = body => fx.db.prepare('UPDATE reviewer_passes SET body_md=?').run(body);
  const resolve = (verifiedBody, capturedBody) => {
    setCapture(capturedBody);
    try {
      return resolveFindingsCaptureIdentity({ rootDir: fx.rootDir, repo, prNumber, headSha: H2, verifiedBody });
    } catch (error) {
      assert.match(error.message, /^findings-capture-not-current: version-mismatch /);
      return null;
    }
  };
  const accepts = (verified, captured) => assert.deepEqual(resolve(verified, captured), { headSha: H2, version: sha256(captured) },
    `${JSON.stringify(verified)} should stand for ${JSON.stringify(captured)}`);
  const refuses = (verified, captured) => assert.equal(resolve(verified, captured), null,
    `${JSON.stringify(verified)} must not stand for ${JSON.stringify(captured)}`);

  accepts('Verdict: Comment only', 'Verdict: Comment only');
  accepts(`a ${MARKER} b`, `a ${SPAN} b`);
  accepts(`${MARKER} leads`, `${SPAN} leads`);
  accepts(`trails ${MARKER}`, `trails ${SPAN}`);
  accepts(`${MARKER}`, SPAN);
  accepts(`key=${MARKER}.`, `key=${SPAN}.`);
  // Adjacent markers each take a non-empty part of one whitespace-free run.
  accepts(`${MARKER}${MARKER}`, 'xy');
  refuses(`${MARKER}${MARKER}`, 'x');
  // The literal after a marker occurs earlier inside the span too; the later split is the one that fits.
  accepts(`${MARKER}-z end`, 'a-b-z end');
  accepts(`${MARKER}x y${MARKER}`, 'pxx yq');
  // A literal marker in the capture matches only a marker in the verified body.
  accepts(`a ${MARKER} b ${MARKER}`, `a ${MARKER} b ${SPAN}`);
  refuses('a b', `a ${MARKER} b`);
  refuses(`a ${SPAN} b`, `a ${MARKER} b`);
  // ADVISORYSETTLE-06: a span may hold inner spaces. Line breaks, empty spans, unanchored ends and
  // out-of-order text all refuse.
  accepts(`a ${MARKER} b`, `a ${SPAN} more b`);
  refuses(`a ${MARKER} b`, `a ${SPAN}\n b`);
  refuses(`a ${MARKER}b`, 'a b');
  refuses(`a ${MARKER} b`, 'a  b');
  refuses(`a ${MARKER} b`, `a ${SPAN} b trailing`);
  refuses(`a ${MARKER} b`, `lead a ${SPAN} b`);
  refuses(`a ${MARKER} b ${MARKER} c`, `a ${SPAN} c ${OTHER_SPAN} b`);
  refuses(`a ${MARKER} b ${MARKER} c`, `a ${SPAN} b c`);
  refuses(`a ${MARKER}`, 'a ');
  refuses(`${MARKER} a`, ' a');
  // CRLF/LF on either side, combined with a marker.
  accepts(`a ${MARKER}\r\nb`, `a ${SPAN}\nb`);
  accepts(`a ${MARKER}\nb`, `a ${SPAN}\r\nb`);
  // A marker cannot absorb a line break.
  refuses(`a ${MARKER}b`, `a ${SPAN}\r\nb`);
  assert.equal(pendingFindings(fx), 0);
});

test('a marker-heavy verified body against a long whitespace-free capture resolves without backtracking blow-up', t => {
  const fx = seed(t);
  const captured = 'x'.repeat(20_000);
  fx.db.prepare('UPDATE reviewer_passes SET body_md=?').run(captured);
  const started = Date.now();
  assert.throws(() => resolveFindingsCaptureIdentity({ rootDir: fx.rootDir, repo, prNumber, headSha: H2,
    verifiedBody: `${MARKER.repeat(12)}y` }), /version-mismatch/);
  assert.ok(Date.now() - started < 5_000, 'bounded by markers x length, not exponential');
});
