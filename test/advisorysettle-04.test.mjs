// ADVISORYSETTLE-04: the findings capture's identity (head and version) comes from one place, the
// captured pass on the live head. These tests drive the real closure orchestration (both snapshot
// builds, the live-review reconcile and `reviewState`) and the real daemon clean-merge attempt through
// `captureReadyFindings`. GitHub is stubbed at the HTTP response so the real review-list reader runs.
// Fixtures are synthetic (repo, PR, SHAs, logins and review text); everything runs offline on a temp root.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

import { maybeDispatchAmaClosureFor } from '../src/ama-closure-orchestration.mjs';
import { runDaemonCleanMergeAttempt } from '../src/daemon-clean-merge.mjs';
import { captureReadyFindings, resolveFindingsCaptureIdentity } from '../src/findings-backlog.mjs';
import { fetchReviewBodiesForHead } from '../src/github-api.mjs';
import { githubOwnerTokens } from '../src/github-owner-token.mjs';
import { buildAdversarialGateSnapshot, pickAdversarialGateStatus } from '../src/adversarial-gate-status.mjs';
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
const X_LOGIN = 'lacey-claude-reviewer[bot]';
const Y_LOGIN = 'lacey-codex-reviewer[bot]';

const finding = (title, file) => `- **${title}**\n  - **File:** \`${file}\`\n  - **Lines:** 3\n  - **Problem:** Synthetic advisory.\n`;
const review = (verdict, blocking, nonBlocking) => [
  '## Summary', 'Synthetic review.', '',
  '## Blocking issues', blocking, '',
  '## Non-blocking issues', nonBlocking, '',
  '## Verdict', verdict, '',
].join('\n');
const REQUEST_CHANGES_BODY = review('Request changes', finding('Original defect', 'src/a.mjs'), '- None.');
const COMMENT_BODY = review('Comment only', '- None.', finding('Rename helper', 'src/a.mjs') + finding('Add a doc line', 'docs/b.md'));
const NEWER_REQUEST_CHANGES_BODY = review('Request changes', finding('Live blocker', 'src/a.mjs'), '- None.');
const sha256 = text => createHash('sha256').update(text).digest('hex');
const silent = { log() {}, info() {}, warn() {}, error() {} };

const ghReview = (id, login, state, commitId, body, submittedAt) => ({
  id, user: { login }, state, commit_id: commitId, body, submitted_at: submittedAt });

function capturePass(db, rootDir, { reviewerClass, headSha, passKind, attemptNumber, body, capturedAt, verdict }) {
  const key = { repo, prNumber, attemptNumber, passKind };
  const pass = beginReviewerPass(rootDir, { ...key, reviewerClass, headSha });
  updateReviewerPassBodyCapture(rootDir, { ...key, bodyMd: body, verdict });
  db.prepare('UPDATE reviewer_passes SET gh_comment_id=?, body_captured_at=? WHERE pass_id=?')
    .run(String(attemptNumber), capturedAt, pass.pass_id);
}

function seed(t, label) {
  const rootDir = mkdtempSync(join(tmpdir(), `advisorysettle-04-${label}-`));
  const db = openReviewStateDb(rootDir);
  ensureReviewStateSchema(db);
  t.after(() => { db.close(); rmSync(rootDir, { recursive: true, force: true }); });
  return { rootDir, db };
}

const insertRow = (db, { reviewer, head, status = 'posted', rereviewReason = null }) => db.prepare(
  `INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,pr_state,revision_ref,review_status,reviewer_head_sha,posted_at,rereview_reason)
   VALUES (?,?,?,?,?,?,?,?,?,?)`).run(repo, prNumber, '2026-01-01', reviewer, 'open', head, status, head,
  status === 'posted' ? POSTED_AT : null, rereviewReason);

const readRow = db => db.prepare('SELECT * FROM reviewed_prs WHERE repo=? AND pr_number=?').get(repo, prNumber);

// Shape A. Family X's first pass on head A requested changes (its GitHub review is now DISMISSED), a
// remediation job requested a re-review, and family Y's comment-only re-review on head B (the live
// head) was captured after the request. The row is on head B, owned by family Y.
function shapeA(t, { reReviewCaptured = true, firstPassCapturedAt = '2026-01-01T00:01:00.000Z' } = {}) {
  const fx = seed(t, 'a');
  insertRow(fx.db, { reviewer: 'codex', head: H2, rereviewReason: `post-fix-review: ${H1.slice(0, 12)}..${H2.slice(0, 12)}` });
  capturePass(fx.db, fx.rootDir, { reviewerClass: 'claude', headSha: H1, passKind: 'first-pass', attemptNumber: 1,
    body: REQUEST_CHANGES_BODY, capturedAt: firstPassCapturedAt, verdict: 'request-changes' });
  if (reReviewCaptured) {
    capturePass(fx.db, fx.rootDir, { reviewerClass: 'codex', headSha: H2, passKind: 'rereview', attemptNumber: 2,
      body: COMMENT_BODY, capturedAt: CAPTURED_AT, verdict: 'comment-only' });
  }
  const completedDir = join(fx.rootDir, 'data', 'follow-up-jobs', 'completed');
  mkdirSync(completedDir, { recursive: true });
  writeFileSync(join(completedDir, `${followUpJobFilePrefix(repo, prNumber)}job-j.json`), `${JSON.stringify({
    jobId: 'job-j', repo, prNumber, status: 'completed', revisionRef: H1,
    createdAt: '2026-01-01T00:00:00.000Z', completedAt: REQUESTED_AT, reviewBody: REQUEST_CHANGES_BODY,
    remediationPlan: { currentRound: 1, maxRounds: 2 },
    reReview: { requested: true, requestedAt: REQUESTED_AT, reason: 'Synthetic fix applied.' },
  }, null, 2)}\n`);
  const reviews = [
    ghReview(1, X_LOGIN, 'DISMISSED', H1, REQUEST_CHANGES_BODY, '2026-01-01T00:01:00Z'),
    ghReview(2, Y_LOGIN, 'COMMENTED', H2, COMMENT_BODY, POSTED_AT),
  ];
  return { ...fx, row: readRow(fx.db), reviews, expectedBody: COMMENT_BODY };
}

// Shape B. A single comment-only first pass on the live head by family X; no follow-up job, and the
// review row carries no body.
function shapeB(t, { capturedBody = COMMENT_BODY, liveBody = capturedBody } = {}) {
  const fx = seed(t, 'b');
  insertRow(fx.db, { reviewer: 'claude', head: H2 });
  capturePass(fx.db, fx.rootDir, { reviewerClass: 'claude', headSha: H2, passKind: 'first-pass', attemptNumber: 1,
    body: capturedBody, capturedAt: CAPTURED_AT, verdict: 'comment-only' });
  const reviews = [ghReview(1, X_LOGIN, 'COMMENTED', H2, liveBody, POSTED_AT)];
  return { ...fx, row: readRow(fx.db), reviews, expectedBody: COMMENT_BODY };
}

const cfg = {
  enabled: true, workerClass: 'hammer', mergeMethod: 'squash', autonomousMergeExecutionEnabled: true,
  strictMode: true, strictNonBlockingRemediation: false,
  eligibility: { riskClasses: ['low', 'medium'], highRiskRequiresTwoKey: false },
  branchProtection: { required: false },
};

// `gh api` for the PR's reviews; every other read is an unexpected call.
function ghStub(reviews) {
  const calls = [];
  const execFileImpl = async (_file, args) => {
    const path = args.find(arg => /^repos\//.test(String(arg))) || '';
    calls.push(path);
    if (/\/pulls\/41\/reviews/.test(path)) {
      const stdout = JSON.stringify(/[?&]page=1(&|$)/.test(path) ? reviews : [])
        .replaceAll('\\u0000', '^@').replaceAll('\\u001b', '^[');
      return { stdout, stderr: '' };
    }
    throw new Error(`unexpected gh read: ${args.join(' ')}`);
  };
  const fetchImpl = async (url, options) => {
    assert.equal(new URL(url).pathname, `/repos/${repo}/pulls/${prNumber}/reviews`);
    assert.equal(new Headers(options.headers).get('authorization'), 'token fixture-token');
    return Response.json(new URL(url).searchParams.get('page') === '1' ? reviews : []);
  };
  return { execFileImpl, fetchImpl, calls };
}

test('exact review reads retry a timed-out gh token lookup', async t => {
  t.mock.method(githubOwnerTokens, 'routedOwner', () => null);
  const signal = new AbortController().signal;
  let lookups = 0;
  const lookup = async (command, args, options) => {
    assert.equal(command, 'gh');
    assert.deepEqual(args, ['auth', 'token', '--hostname', 'github.com']);
    assert.equal(options.signal, signal);
    assert.equal(options.killSignal, 'SIGKILL');
    assert.ok(options.timeout > 0);
    lookups += 1;
    if (lookups === 1) throw Object.assign(new Error('gh timed out'), { killed: true, signal: 'SIGKILL' });
    return { stdout: 'fixture-token\n' };
  };
  const { fetchImpl } = ghStub([ghReview(1, X_LOGIN, 'COMMENTED', H2, COMMENT_BODY, POSTED_AT)]);
  const reviews = await fetchReviewBodiesForHead(lookup, repo, prNumber, H2, {
    preserveBodyBytes: true, env: {}, fetchImpl, signal,
  });
  assert.equal(lookups, 2);
  assert.deepEqual(reviews, [COMMENT_BODY]);
});

test('exact review reads normalize github.com and refuse empty fallback authentication', async t => {
  const route = t.mock.method(githubOwnerTokens, 'routedOwner', () => null);
  const { fetchImpl } = ghStub([ghReview(1, X_LOGIN, 'COMMENTED', H2, COMMENT_BODY, POSTED_AT)]);
  const env = { GH_HOST: ' GITHUB.COM ', GH_TOKEN: ' fixture-token ' };
  const reviews = await fetchReviewBodiesForHead(async () => assert.fail('token already configured'), repo, prNumber, H2,
    { preserveBodyBytes: true, env, fetchImpl });
  assert.deepEqual(reviews, [COMMENT_BODY]);
  assert.ok(route.mock.callCount());
  await assert.rejects(fetchReviewBodiesForHead(async (_cmd, argv) => {
    assert.deepEqual(argv, ['auth', 'token', '--hostname', 'github.com']);
    return { stdout: ' \n' };
  }, repo, prNumber, H2, { preserveBodyBytes: true, env: { ...env, GH_TOKEN: ' ' },
    fetchImpl: () => assert.fail('unauthenticated request') }), /No GitHub credential/);
});

test('enterprise exact review reads skip github.com owner routing', async t => {
  const route = t.mock.method(githubOwnerTokens, 'routedOwner', () => 'sample');
  const lookup = t.mock.fn(async (command, args, { env }) => {
    assert.equal(command, 'gh');
    assert.deepEqual(args, ['auth', 'token', '--hostname', 'ghe.example.com']);
    assert.equal(env.GH_ENTERPRISE_TOKEN, 'enterprise-token');
    return { stdout: `${env.GH_ENTERPRISE_TOKEN}\n` };
  });
  const reviews = await fetchReviewBodiesForHead(lookup, repo, prNumber, H2, {
    preserveBodyBytes: true, env: { GH_HOST: 'ghe.example.com', GH_ENTERPRISE_TOKEN: 'enterprise-token' },
    fetchImpl: async (url, { headers }) => {
      assert.equal(new URL(url).origin, 'https://ghe.example.com');
      assert.equal(new URL(url).pathname, `/api/v3/repos/${repo}/pulls/${prNumber}/reviews`);
      assert.equal(new Headers(headers).get('authorization'), 'token enterprise-token');
      return Response.json([ghReview(1, X_LOGIN, 'COMMENTED', H2, COMMENT_BODY, POSTED_AT)]);
    },
  });
  assert.equal(route.mock.callCount(), 0);
  assert.equal(lookup.mock.callCount(), 1);
  assert.deepEqual(reviews, [COMMENT_BODY]);
});

async function driveClosure(fx, { reviews = fx.reviews, lookupError = null, warnings = [] } = {}) {
  const daemon = { calls: [], results: [] };
  const gh = ghStub(reviews);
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
    fetchLatestHeadReviewBodiesImpl: async (repoPath, pr, head, options = {}) => {
      if (lookupError) throw lookupError;
      const bodies = await fetchReviewBodiesForHead(gh.execFileImpl, repoPath, pr, head, {
        ...options, preserveBodyBytes: true,
        env: { GH_TOKEN: 'fixture-token', GHA_ADAPTER_BIN: '/fixture/github-adapter' }, fetchImpl: gh.fetchImpl,
      });
      assert.deepEqual(gh.calls, []);
      return bodies;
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
  return { result, daemon, warnings };
}

const pendingFindings = fx => fx.db.prepare('SELECT count(*) n FROM finding_backlog WHERE outcome IS NULL').get().n;
const capturePredicateWarnings = warnings => warnings.filter(message => /findings-capture/.test(message));

const crlf = text => text.replace(/\n/g, '\r\n');
const expectCaptured = async (fx, options) => {
  const { result, daemon, warnings } = await driveClosure(fx, options);
  assert.equal(daemon.calls.length, 1, `the daemon attempt was reached: ${JSON.stringify(result)}`);
  assert.deepEqual(capturePredicateWarnings(warnings), []);
  assert.equal(daemon.results[0].disposition, DAEMON_MERGE_DISPOSITION.MERGED);
  assert.equal(pendingFindings(fx), 2);
};

for (const [label, text] of [['literal Unicode escape', '\\u0000'], ['actual ESC', '\x1b'], ['actual NUL', '\0']]) {
  test(`live review identity reaches merge with ${label}`, async t => {
    const fx = shapeB(t, { capturedBody: COMMENT_BODY.replace('Synthetic review.', `Quoted \`${text}\`.`) });
    const { stdout } = await ghStub(fx.reviews).execFileImpl('gh', ['api', `repos/${repo}/pulls/${prNumber}/reviews?page=1`]);
    if (text === '\\u0000') {
      assert.throws(() => JSON.parse(stdout), SyntaxError);
    } else {
      const [{ body: verifiedBody }] = JSON.parse(stdout);
      assert.throws(() => resolveFindingsCaptureIdentity({
        rootDir: fx.rootDir, repo, prNumber, headSha: H2, verifiedBody,
      }), /version-mismatch/);
    }
    await expectCaptured(fx);
  });
}

// What failed on main for each reproduction below is recorded in docs/changes/ADVISORYSETTLE-04.md.
test('shape A: a re-review by another family on the live head captures (byte-identical live body)', async t => {
  await expectCaptured(shapeA(t));
});

test('shape A: an older-head pass captured later than the re-review is the final review, so the capture refuses it by head', async t => {
  // The backlog's candidates are the PR's newest captured pass, so findings would be stored from the
  // head-A pass: a capture on head B must refuse rather than succeed having stored nothing.
  const fx = shapeA(t, { firstPassCapturedAt: '2026-01-01T00:20:00.000Z' });
  const { daemon, warnings } = await driveClosure(fx);
  assert.equal(daemon.results[0].reason, 'findings-capture-pending');
  assert.match(capturePredicateWarnings(warnings)[0], /findings-capture-not-current: head-mismatch \(expected head bbbbbbbb .*found head aaaaaaaa /);
  assert.equal(pendingFindings(fx), 0);
});

test('shape B: a single comment-only first pass on the live head captures (byte-identical live body)', async t => {
  await expectCaptured(shapeB(t));
});

test('shape B: a live body served with CRLF line endings is the captured pass and captures', async t => {
  // main: no follow-up job means no -03 override, so the version was the CRLF body's digest: version-mismatch.
  await expectCaptured(shapeB(t, { liveBody: crlf(COMMENT_BODY) }));
});

test('shape B: the published gate settles from the captured pass when the review row carries no body', async t => {
  const fx = shapeB(t);
  const snapshot = await buildAdversarialGateSnapshot(fx.rootDir, { repo, prNumber, headSha: H2, reviewRow: fx.row });
  const decision = pickAdversarialGateStatus({ ...snapshot, env: {} });
  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'review-settled');
});

test('shape B: the gate prefers the current live blocker and waits if the live lookup failed', async t => {
  const fx = shapeB(t);
  const options = { repo, prNumber, headSha: H2, reviewRow: fx.row, includeSettledReview: true };
  const snapshot = await buildAdversarialGateSnapshot(fx.rootDir, { ...options,
    liveHeadReview: { resolved: true, bodies: [NEWER_REQUEST_CHANGES_BODY] } });
  assert.equal(snapshot.settledReview.verdict, 'request-changes');
  assert.equal(pickAdversarialGateStatus({ ...snapshot, env: {} }).reason, 'blocking-review');
  const unreadable = await buildAdversarialGateSnapshot(fx.rootDir, { ...options,
    liveHeadReview: { resolved: false } });
  assert.equal(pickAdversarialGateStatus({ ...unreadable, env: {} }).reason, 'awaiting-ledger');
});

test('shape B: a resolved lookup without a verdict uses stored first-pass evidence for status', async t => {
  const fx = shapeB(t);
  const liveHeadReview = { resolved: true, bodies: ['Review in progress.'] };
  for (const reviewRow of [fx.row, { ...fx.row, review_body: COMMENT_BODY }]) {
    const snapshot = await buildAdversarialGateSnapshot(fx.rootDir, {
      repo, prNumber, headSha: H2, reviewRow, liveHeadReview, includeSettledReview: true,
    });
    assert.equal(pickAdversarialGateStatus({ ...snapshot, env: {} }).reason, 'review-settled');
    assert.equal(snapshot.settledReview.verdict, '', 'merge authority still needs a live verdict');
  }
});

test('a captured review without a head cannot settle a posted row without a head', () => {
  const decision = pickAdversarialGateStatus({ reviewRow: { review_status: 'posted', reviewer: 'claude' },
    capturedReview: { body: COMMENT_BODY }, env: {} });
  assert.equal(decision.reason, 'awaiting-ledger');
});

test('capture identity from a fresh store reports the missing pass predicate', t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'advisorysettle-fresh-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  assert.throws(() => resolveFindingsCaptureIdentity({ rootDir, repo, prNumber, headSha: H2, verifiedBody: COMMENT_BODY }),
    /findings-capture-not-current: no-captured-pass/);
});

test('the published gate stays pending when the row has no body and no pass is captured on the head', async t => {
  const fx = shapeB(t);
  fx.db.prepare('UPDATE reviewer_passes SET head_sha=?').run(H1);
  const snapshot = await buildAdversarialGateSnapshot(fx.rootDir, { repo, prNumber, headSha: H2, reviewRow: fx.row });
  assert.equal(pickAdversarialGateStatus({ ...snapshot, env: {} }).reason, 'awaiting-ledger');
});

test('the published gate does not settle a captured Request changes as clean', async t => {
  const fx = shapeB(t);
  fx.db.prepare('UPDATE reviewer_passes SET body_md=?').run(REQUEST_CHANGES_BODY);
  const snapshot = await buildAdversarialGateSnapshot(fx.rootDir, { repo, prNumber, headSha: H2, reviewRow: fx.row });
  const decision = pickAdversarialGateStatus({ ...snapshot, env: {} });
  assert.equal(decision.state, 'failure');
  assert.equal(decision.reason, 'blocking-review');
});

for (const [label, build] of [['A', shapeA], ['B', shapeB]]) {
  test(`shape ${label}: a newer live Request changes still blocks before the daemon attempt`, async t => {
    const fx = build(t);
    const reviews = [...fx.reviews, ghReview(9, label === 'A' ? Y_LOGIN : X_LOGIN, 'CHANGES_REQUESTED', H2,
      NEWER_REQUEST_CHANGES_BODY, '2026-01-01T00:30:00Z')];
    const { result, daemon } = await driveClosure(fx, { reviews });
    assert.notEqual(result.reason, 'daemon-merged');
    assert.equal(daemon.calls.length, 0);
    assert.equal(pendingFindings(fx), 0);
  });

  test(`shape ${label}: a failed live lookup still fails closed`, async t => {
    const fx = build(t);
    const { result, daemon } = await driveClosure(fx, { lookupError: new Error('synthetic lookup failure') });
    assert.notEqual(result.reason, 'daemon-merged');
    assert.equal(daemon.calls.length, 0);
    assert.equal(pendingFindings(fx), 0);
  });

  test(`shape ${label}: no verdict-bearing review on the head still fails closed`, async t => {
    const fx = build(t);
    const { result, daemon } = await driveClosure(fx, { reviews: [] });
    assert.notEqual(result.reason, 'daemon-merged');
    assert.equal(daemon.calls.length, 0);
    assert.equal(pendingFindings(fx), 0);
  });

  test(`shape ${label}: a live clean review that is not the captured pass defers, naming the version predicate`, async t => {
    const fx = build(t);
    const edited = COMMENT_BODY.replace('Rename helper', 'Rename the helper');
    const reviews = fx.reviews.map(entry => (entry.commit_id === H2 ? { ...entry, body: edited } : entry));
    const { daemon, warnings } = await driveClosure(fx, { reviews });
    assert.equal(daemon.results[0].reason, 'findings-capture-pending');
    const [line] = capturePredicateWarnings(warnings);
    assert.match(line, /findings-capture-not-current: version-mismatch \(expected head bbbbbbbb version [0-9a-f]{8}; found head bbbbbbbb version [0-9a-f]{8}\)/);
    assert.ok(line.includes(`version ${sha256(edited).slice(0, 8)};`) && line.includes(`found head bbbbbbbb version ${sha256(COMMENT_BODY).slice(0, 8)})`));
    assert.equal(pendingFindings(fx), 0);
  });
}

test('shape A: a re-review that is not captured yet keeps closure waiting', async t => {
  const fx = shapeA(t, { reReviewCaptured: false });
  const { result, daemon } = await driveClosure(fx);
  assert.notEqual(result.reason, 'daemon-merged');
  assert.equal(daemon.calls.length, 0);
  assert.equal(pendingFindings(fx), 0);
});

test('captureReadyFindings names each failed predicate with head and version prefixes', t => {
  const fx = shapeA(t);
  const input = { rootDir: fx.rootDir, repo, prNumber, headSha: H2, version: sha256(COMMENT_BODY), count: 2 };
  const refusal = overrides => { try { captureReadyFindings({ ...input, ...overrides }); } catch (error) { return error; } return null; };
  const bodyVersion = sha256(COMMENT_BODY).slice(0, 8);
  // head mismatch: the newest captured pass is on another head.
  const wrongHead = refusal({ headSha: 'c'.repeat(40) });
  assert.equal(wrongHead.message,
    `findings-capture-not-current: head-mismatch (expected head cccccccc version ${bodyVersion}; found head bbbbbbbb version ${bodyVersion})`);
  // missing version.
  assert.equal(refusal({ version: '' }).message,
    `findings-capture-not-current: missing-version (expected head bbbbbbbb version none; found head bbbbbbbb version ${bodyVersion})`);
  // version mismatch.
  const other = sha256('another body');
  assert.equal(refusal({ version: other }).message,
    `findings-capture-not-current: version-mismatch (expected head bbbbbbbb version ${other.slice(0, 8)}; found head bbbbbbbb version ${bodyVersion})`);
  // no captured pass at all.
  fx.db.prepare('DELETE FROM review_findings').run();
  fx.db.prepare('DELETE FROM reviewer_passes').run();
  assert.equal(refusal().message,
    `findings-capture-not-current: no-captured-pass (expected head bbbbbbbb version ${bodyVersion}; found head none version none)`);
  assert.equal(pendingFindings(fx), 0);
});
