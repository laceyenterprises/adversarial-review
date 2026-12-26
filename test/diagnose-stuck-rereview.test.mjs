import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import { appendAmaAuditAttempt, PUBLISHED_AWAITING_EXACT_HEAD_REVIEW } from '../src/ama/audit.mjs';
import { recordHammerPhase } from '../src/ama/hammer-outcome.mjs';
import { recordHammerEarlyFailure } from '../src/ama/hammer-terminal-audit.mjs';
import { acquireAmaCloserLease, updateAmaCloserLease } from '../src/ama/closer-lease.mjs';
import { buildEtagCallKey, putCachedEtag } from '../src/etag-cache.mjs';
import { ensureReviewStateSchema, openReviewStateDb } from '../src/review-state.mjs';
import { isExplicitOperatorReviewRetrigger } from '../src/first-pass-review-suppression.mjs';
import {
  applyStuckRereviewRows,
  buildFollowUpJobFilenameIndex,
  readJobsForPR,
} from '../src/diagnose-stuck-rereview.mjs';
import { collectReviewLatencyReport } from '../src/review-latency-report.mjs';
import {
  readReviewerCredentialOutage,
  recordCascadeFailure,
  recordReviewerCredentialFailure,
  recordUnverifiedReviewerCredentialSuccess,
  shouldPauseReviewerModel,
} from '../src/reviewer-cascade.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const SCRIPT = join(REPO_ROOT, 'src', 'diagnose-stuck-rereview.mjs');
const execFileAsync = promisify(execFile);

function makeRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'diagnose-stuck-rereview-'));
  mkdirSync(join(root, 'data'), { recursive: true });
  mkdirSync(join(root, 'data', 'follow-up-jobs', 'completed'), { recursive: true });
  mkdirSync(join(root, 'data', 'follow-up-jobs', 'pending'), { recursive: true });
  if (t && typeof t.after === 'function') {
    t.after(() => rmSync(root, { recursive: true, force: true }));
  }
  return root;
}

function seedReviewedPRsRow(root, fields) {
  const db = openReviewStateDb(root);
  try {
    ensureReviewStateSchema(db);
    const merged = {
      repo: 'laceyenterprises/agent-os',
      pr_number: 1000,
      reviewed_at: '2026-05-29T20:00:00.000Z',
      reviewer: 'claude',
      pr_state: 'open',
      review_status: 'pending',
      review_attempts: 1,
      last_attempted_at: null,
      posted_at: null,
      rereview_requested_at: null,
      rereview_reason: null,
      reviewer_head_sha: null,
      revision_ref: null,
      failed_at: null,
      ...fields,
    };
    db.prepare(
      `INSERT INTO reviewed_prs
        (repo, pr_number, reviewed_at, reviewer, pr_state, review_status, review_attempts,
         last_attempted_at, posted_at, rereview_requested_at, rereview_reason, reviewer_head_sha,
         revision_ref, failed_at)
       VALUES
        (@repo, @pr_number, @reviewed_at, @reviewer, @pr_state, @review_status, @review_attempts,
         @last_attempted_at, @posted_at, @rereview_requested_at, @rereview_reason, @reviewer_head_sha,
         @revision_ref, @failed_at)`
    ).run(merged);
  } finally {
    db.close();
  }
  return fields;
}

function seedCompletedJob(root, { repo = 'laceyenterprises/agent-os', prNumber = 1000, completedAt = '2026-05-30T00:41:06.559Z', revisionRef = 'sha-old-1234', reReviewRequested = true } = {}) {
  const filename = `${repo.replace('/', '__')}-pr-${prNumber}-2026-05-29T23-24-31-830Z.json`;
  writeFileSync(
    join(root, 'data', 'follow-up-jobs', 'completed', filename),
    JSON.stringify({
      repo,
      prNumber,
      status: 'completed',
      completedAt,
      revisionRef,
      reReview: { requested: reReviewRequested, requestedAt: completedAt, reason: 'fixture' },
    }, null, 2),
    'utf8'
  );
}

function seedReviewerPass(root, fields = {}) {
  const db = openReviewStateDb(root);
  try {
    ensureReviewStateSchema(db);
    const merged = {
      repo: 'laceyenterprises/agent-os',
      pr_number: 1000,
      attempt_number: 1,
      reviewer_class: 'gemini',
      reviewer_model: 'gemini',
      pass_kind: 'rereview',
      started_at: '2026-05-29T22:01:00.000Z',
      ended_at: '2026-05-29T22:02:00.000Z',
      status: 'completed',
      head_sha: 'sha-reviewed-1234',
      verdict: 'comment-only',
      body_md: 'landed review body',
      gh_comment_id: 'IC_fixture',
      metadata_json: '{}',
      ...fields,
    };
    db.prepare(
      `INSERT INTO reviewer_passes (
         repo, pr_number, attempt_number, reviewer_class, reviewer_model, pass_kind,
         started_at, ended_at, status, head_sha, verdict, body_md, gh_comment_id, metadata_json
       ) VALUES (
         @repo, @pr_number, @attempt_number, @reviewer_class, @reviewer_model, @pass_kind,
         @started_at, @ended_at, @status, @head_sha, @verdict, @body_md, @gh_comment_id, @metadata_json
       )`
    ).run(merged);
  } finally {
    db.close();
  }
}

async function runDiagnose(root, ...extraArgs) {
  try {
    const { stdout, stderr } = await execFileAsync('node', [SCRIPT, '--root-dir', root, '--json', ...extraArgs],
      { env: { ...process.env, HAM_HQ_ROOT: root } });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return { code: err.code ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
  }
}

test('reports an ownerless posted mismatch without queuing a wake, including under --apply', async t => {
  const root = makeRoot(t);
  const repo = 'example/head-mismatch';
  const reviewedHead = 'a'.repeat(40), observedHead = 'b'.repeat(40);
  const row = { repo, review_status: 'posted', reviewer_head_sha: reviewedHead, revision_ref: reviewedHead };
  for (const prNumber of [1, 2, 3, 4, 5, 6]) {
    seedReviewedPRsRow(root, { ...row, pr_number: prNumber,
      rereview_requested_at: prNumber === 2 ? new Date().toISOString() : null });
    putCachedEtag(root, buildEtagCallKey({ repo, prNumber, category: 'pr_head_state',
      endpoint: 'GET /repos/{owner}/{repo}/pulls/{pull_number}',
      params: { owner: 'example', repo: 'head-mismatch', pull_number: prNumber } }), 'fixture', {
      number: prNumber, state: 'open', base: { repo: { full_name: repo } }, head: { sha: [4, 6].includes(prNumber) ? reviewedHead : observedHead },
    });
  }
  acquireAmaCloserLease({ rootDir: root, repo, prNumber: 3, headSha: observedHead });
  for (const prNumber of [4, 5]) {
    const stopped = { repo, prNumber, headSha: reviewedHead };
    const lrqId = `lrq_fixture-${prNumber}`;
    acquireAmaCloserLease({ rootDir: root, ...stopped });
    updateAmaCloserLease({ rootDir: root, ...stopped, lrqId, status: 'dispatched' });
    updateAmaCloserLease({ rootDir: root, ...stopped, status: 'terminal', terminalOutcome: 'deferred' });
    const env = { HAM_HQ_ROOT: root, HQ_LAUNCH_REQUEST_ID: lrqId, HQ_WORKER_RUN_ID: 'wrun_a',
      HAM_REPO: repo, HAM_PR_NUMBER: String(prNumber), HAM_REVIEWED_SHA: reviewedHead };
    recordHammerEarlyFailure('required-checks-failed', { env, final: true });
    recordHammerEarlyFailure('rewrite-requires-native-publication', { env });
    if (prNumber === 4) {
      // Directory order differs from receipt order. An older run must not hide the refusal.
      recordHammerPhase('required-checks-failed', { env: { ...env, HQ_WORKER_RUN_ID: 'wrun_z' }, now: new Date(0) });
    }
  }
  recordHammerEarlyFailure('rewrite-requires-native-publication', { env: { HAM_HQ_ROOT: root,
    HQ_LAUNCH_REQUEST_ID: 'lrq_fixture-6', HAM_REPO: repo, HAM_PR_NUMBER: '6', HAM_REVIEWED_SHA: reviewedHead } });
  const dry = await runDiagnose(root);
  assert.equal(dry.code, 4, dry.stderr);
  const report = JSON.parse(dry.stdout);
  assert.deepEqual(report.rows.filter(entry => entry.classification.stuck).map(({ row }) => row.pr_number), [1, 4, 5, 6]);
  assert.deepEqual([report.rows[0].classification.reviewedHead, report.rows[0].classification.observedHead],
    [reviewedHead, observedHead]);
  for (const { row, classification } of report.rows.filter(({ row }) => [4, 5, 6].includes(row.pr_number))) {
    assert.equal(classification.stopReason, 'rewrite-requires-native-publication', `PR ${row.pr_number}`);
  }
  const apply = await runDiagnose(root, '--apply');
  assert.equal(apply.code, 0, apply.stderr);
  assert.deepEqual(JSON.parse(apply.stdout).applyResults, []);
});

test('rewrite refusal preserves the phase receipt after merge or publication', t => {
  const hqRoot = makeRoot(t);
  const repo = 'example/head-publication', headSha = 'c'.repeat(40);
  for (const [prNumber, outcome, phase] of [[1, 'succeeded', 'merged'], [2, PUBLISHED_AWAITING_EXACT_HEAD_REVIEW, 'published']]) {
    const launchRequestId = `lrq_fixture-${prNumber}`;
    const env = { HAM_HQ_ROOT: hqRoot, HQ_LAUNCH_REQUEST_ID: launchRequestId, HQ_WORKER_RUN_ID: 'wrun_fixture',
      HAM_REPO: repo, HAM_PR_NUMBER: String(prNumber), HAM_REVIEWED_SHA: headSha };
    appendAmaAuditAttempt({ hqRoot, repo, prNumber, headSha, attempt: { outcome, launchRequestId } });
    recordHammerPhase(phase, { env });
    const path = join(hqRoot, 'dispatch', launchRequestId, 'hammer-progress', 'wrun_fixture', 'last-phase.json');
    const before = readFileSync(path, 'utf8');
    recordHammerEarlyFailure('rewrite-requires-native-publication', { env, final: true });
    assert.equal(readFileSync(path, 'utf8'), before);
  }
});

test('diagnoses overdue upstream holds in queue and exact-PR scans without re-arming them', async (t) => {
  const root = makeRoot(t);
  const repo = 'example/review-fixture';
  const head = 'a'.repeat(40);
  const now = Date.now();
  const old = new Date(now - 10 * 60_000).toISOString();
  const fresh = new Date(now - 60_000).toISOString();
  const row = { repo, review_status: 'pending-upstream', reviewer_head_sha: head, revision_ref: head };
  seedReviewedPRsRow(root, { ...row, pr_number: 1, failed_at: old });
  seedReviewedPRsRow(root, { ...row, pr_number: 2, failed_at: fresh, last_attempted_at: old });
  seedReviewedPRsRow(root, { ...row, pr_number: 3, failed_at: old, pr_state: 'closed' });
  seedReviewedPRsRow(root, { ...row, pr_number: 4, failed_at: old });
  recordCascadeFailure(root, { repo, prNumber: 1, failedAt: old, failureClass: 'reviewer-timeout' });
  const db = openReviewStateDb(root);
  db.prepare('UPDATE reviewed_prs SET quota_reset_at_utc = ? WHERE pr_number = 4')
    .run(new Date(now + 60 * 60_000).toISOString());
  db.close();

  const queue = await runDiagnose(root);
  assert.equal(queue.code, 4, queue.stderr);
  const report = JSON.parse(queue.stdout);
  assert.equal(report.stuckCount, 1);
  const rows = report.rows.sort((a, b) => a.row.pr_number - b.row.pr_number);
  assert.deepEqual(rows.map(({ row, classification }) =>
    [row.pr_number, row.review_status, classification.stuck]), [
    [1, 'pending-upstream', true], [2, 'pending-upstream', false], [4, 'pending-upstream', false],
  ]);
  assert.ok(rows[0].classification.hints.includes('last upstream failure class=reviewer-timeout'));
  assert.match(rows[0].classification.suggestedAction, /--exact-head-now/);
  assert.match(rows[2].classification.reason, /upstream retry is scheduled/);
  const exact = await runDiagnose(root, '--repo', repo, '--pr', '1', '--apply');
  assert.equal(exact.code, 0, exact.stderr);
  assert.equal(JSON.parse(exact.stdout).stuckCount, 1);
  assert.deepEqual(JSON.parse(exact.stdout).applyResults.map(({ reason }) => reason), ['pending-upstream-diagnostic-only']);
});

test('reports a reviewer route waiting for recovery evidence', async (t) => {
  const root = makeRoot(t);
  const repo = 'example/review-fixture';
  seedReviewedPRsRow(root, { repo, review_status: 'pending-upstream', failed_at: '2026-01-02T03:04:05.000Z' });
  const db = openReviewStateDb(root);
  db.prepare('UPDATE reviewed_prs SET failure_message = ?').run('[outage-transient:reviewer-credential:fixture-reviewer] synthetic');
  db.close();
  for (const prNumber of [1, 2]) {
    recordReviewerCredentialFailure(root, {
      reviewerModel: 'fixture-reviewer', repo, prNumber, failedAt: '2026-01-02T03:04:05.000Z',
    });
  }
  assert.equal(shouldPauseReviewerModel(root, 'fixture-reviewer', { now: '2026-01-02T03:10:00.000Z' }).probe, true);
  const reservedOutage = readReviewerCredentialOutage(root, 'fixture-reviewer');
  for (const postedAt of [undefined, 'not-a-timestamp', '2026-01-02T03:09:59.999Z']) {
    assert.equal(recordUnverifiedReviewerCredentialSuccess(root, 'fixture-reviewer', postedAt), false);
    assert.deepEqual(readReviewerCredentialOutage(root, 'fixture-reviewer'), reservedOutage);
  }
  assert.equal(recordUnverifiedReviewerCredentialSuccess(root, 'fixture-reviewer', '2026-01-02T03:10:05.000Z'), true);
  const result = await runDiagnose(root);
  assert.equal(result.code, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.match(report.rows[0].classification.reason, /held by recovering reviewer route fixture-reviewer/);
  assert.deepEqual(report.reviewerRouteRecoveries, [{
    route: 'fixture-reviewer', status: 'recovering', startedAt: '2026-01-02T03:04:05.000Z',
    nextProbeAt: '2026-01-02T03:15:00.000Z', probesExhausted: false,
    lastUnverifiedSuccessAt: '2026-01-02T03:10:05.000Z',
  }]);
});

test('probe success rejects a non-string post or malformed reservation without writing state', (t) => {
  const root = makeRoot(t);
  const model = 'fixture-reviewer';
  const stateDir = join(root, 'data', 'reviewer-credential-outages');
  mkdirSync(stateDir, { recursive: true });
  const statePath = join(stateDir, `${model}.json`);
  for (const [lastProbeAt, postedAt] of [
    ['2026-01-02T03:10:00.000Z', 2027],
    ['corrupted', '2026-01-02T03:10:05.000Z'],
  ]) {
    const state = JSON.stringify({ active: true, lastProbeAt });
    writeFileSync(statePath, state);
    assert.equal(recordUnverifiedReviewerCredentialSuccess(root, model, postedAt), false);
    assert.equal(readFileSync(statePath, 'utf8'), state);
  }
});

test('not stuck when no rereview_requested_at is set', async (t) => {
  const root = makeRoot(t);
  seedReviewedPRsRow(root, { rereview_requested_at: null });
  const result = await runDiagnose(root);
  assert.equal(result.code, 0, `expected exit 0; got ${result.code}\nstderr:\n${result.stderr}`);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.stuckCount, 0);
  assert.equal(payload.totalCandidates, 0); // SQL filter excludes null rereview_requested_at
});

test('not stuck when last_attempted_at >= rereview_requested_at and a review landed', async (t) => {
  const root = makeRoot(t);
  seedReviewedPRsRow(root, {
    rereview_requested_at: '2026-05-29T22:00:00.000Z',
    last_attempted_at: '2026-05-29T22:01:00.000Z',
  });
  seedReviewerPass(root, {
    started_at: '2026-05-29T22:01:00.000Z',
    ended_at: '2026-05-29T22:02:00.000Z',
    status: 'completed',
    gh_comment_id: 'IC_landed',
  });
  const result = await runDiagnose(root);
  assert.equal(result.code, 0);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.stuckCount, 0);
  assert.equal(payload.totalCandidates, 1);
  assert.match(payload.rows[0].classification.reason, /review pass landed/);
});

test('stuck when a reviewer attempt happened but no review landed', async (t) => {
  const root = makeRoot(t);
  const requestedAt = '2026-05-29T22:00:00.000Z';
  seedReviewedPRsRow(root, {
    rereview_requested_at: requestedAt,
    last_attempted_at: '2026-05-29T22:01:00.000Z',
    reviewer_head_sha: '38a76e7-failed-head',
  });
  seedCompletedJob(root, { completedAt: requestedAt, reReviewRequested: true });
  seedReviewerPass(root, {
    attempt_number: 2,
    started_at: '2026-05-29T22:01:00.000Z',
    ended_at: '2026-05-29T22:02:00.000Z',
    status: 'failed',
    head_sha: '38a76e7-failed-head',
    verdict: null,
    body_md: null,
    gh_comment_id: null,
  });

  const result = await runDiagnose(root, '--threshold-minutes', '5');
  assert.equal(result.code, 4, `expected exit 4 (stuck found); got ${result.code}\nstderr:\n${result.stderr}`);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.stuckCount, 1);
  assert.equal(payload.rows[0].reviewPassInfo.landedAfterRereview, 0);
  assert.equal(payload.rows[0].reviewPassInfo.latestPass.status, 'failed');
  assert.ok(
    payload.rows[0].classification.hints.some((hint) => (
      hint.includes('no completed GitHub review pass landed')
      && hint.includes('latest reviewer pass status=failed')
    )),
    'diagnostic should explain that the attempted reviewer pass never landed a review',
  );
});

test('not stuck when rereview is younger than threshold', async (t) => {
  const root = makeRoot(t);
  const recent = new Date(Date.now() - 60_000).toISOString(); // 1 min ago
  seedReviewedPRsRow(root, { rereview_requested_at: recent, last_attempted_at: '2026-05-29T22:00:00.000Z' });
  const result = await runDiagnose(root, '--threshold-minutes', '5');
  assert.equal(result.code, 0);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.stuckCount, 0);
});

test('stuck when rereview_requested_at is older than threshold and no spawn happened', async (t) => {
  const root = makeRoot(t);
  const old = '2026-05-29T22:00:00.000Z';
  seedReviewedPRsRow(root, {
    rereview_requested_at: old,
    last_attempted_at: '2026-05-29T21:00:00.000Z', // older than rereview = no spawn since
  });
  seedCompletedJob(root, { completedAt: old, reReviewRequested: true });
  const result = await runDiagnose(root, '--threshold-minutes', '5');
  assert.equal(result.code, 4, `expected exit 4 (stuck found); got ${result.code}`);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.stuckCount, 1);
  assert.ok(payload.rows[0].classification.suggestedAction.includes('npm run retrigger-review'));
});

test('--apply wakes stuck pending rereview rows without reason rewrite or destructive reset', async (t) => {
  const root = makeRoot(t);
  const old = '2026-05-29T22:00:00.000Z';
  seedReviewedPRsRow(root, {
    rereview_requested_at: old,
    rereview_reason: 'worker requested rereview',
    last_attempted_at: '2026-05-29T21:00:00.000Z',
    review_attempts: 3,
    reviewer_head_sha: 'head-under-review',
    revision_ref: 'head-under-review',
  });
  seedCompletedJob(root, { completedAt: old, reReviewRequested: true });

  const result = await runDiagnose(root, '--threshold-minutes', '5', '--apply');
  assert.equal(result.code, 0, `expected exit 0; got ${result.code}\nstderr:\n${result.stderr}`);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.stuckCount, 1);
  assert.equal(payload.appliedCount, 1);
  assert.equal(payload.failedApplyCount, 0);

  const db = openReviewStateDb(root);
  try {
    const row = db.prepare(
      `SELECT review_status, review_attempts, last_attempted_at, rereview_requested_at,
              rereview_reason, reviewer_head_sha
         FROM reviewed_prs
        WHERE repo = ? AND pr_number = ?`
    ).get('laceyenterprises/agent-os', 1000);
    assert.equal(row.review_status, 'pending');
    assert.equal(row.review_attempts, 3);
    assert.equal(row.last_attempted_at, '2026-05-29T21:00:00.000Z');
    assert.equal(row.reviewer_head_sha, 'head-under-review');
    assert.equal(row.rereview_requested_at, old);
    assert.equal(row.rereview_reason, 'worker requested rereview');
    assert.equal(isExplicitOperatorReviewRetrigger(row), false);
  } finally {
    db.close();
  }
  const wake = JSON.parse(readFileSync(join(root, 'data', 'watcher-wake.json'), 'utf8'));
  assert.equal(wake.reason, 'stuck-rereview-watchdog');
  assert.equal(wake.repo, 'laceyenterprises/agent-os');
  assert.equal(wake.pr_number, 1000);
  assert.equal(wake.head_sha, 'head-under-review');
  assert.equal(payload.applyResults[0].wakeRequested, true);
  assert.equal(payload.applyResults[0].reason, 'watchdog-rereview-wake-requested');
});

test('--apply preserves load-bearing rereview_reason markers while waking watcher', async (t) => {
  const markerReasons = [
    'retrigger-review: operator wants this exact head reviewed now',
    'auto-refresh: posted review on stale head',
    'FSR-06B: trailer-only head move detected; reviewed=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa live=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    'FSR-06B declined: terminal-closer-head; reviewed=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa live=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  ];

  for (const [index, reason] of markerReasons.entries()) {
    const root = makeRoot(t);
    const old = '2026-05-29T22:00:00.000Z';
    const prNumber = 1000 + index;
    const head = `marker-head-${index}`;
    seedReviewedPRsRow(root, {
      pr_number: prNumber,
      rereview_requested_at: old,
      rereview_reason: reason,
      last_attempted_at: '2026-05-29T21:00:00.000Z',
      reviewer_head_sha: head,
      revision_ref: head,
    });
    seedCompletedJob(root, { prNumber, completedAt: old, reReviewRequested: true });

    const result = await runDiagnose(root, '--repo', 'laceyenterprises/agent-os', '--pr', String(prNumber), '--threshold-minutes', '5', '--apply');
    assert.equal(result.code, 0, `expected marker apply exit 0; got ${result.code}\nstderr:\n${result.stderr}`);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.appliedCount, 1);
    assert.equal(payload.failedApplyCount, 0);

    const db = openReviewStateDb(root);
    try {
      const row = db.prepare(
        `SELECT rereview_requested_at, rereview_reason
           FROM reviewed_prs
          WHERE repo = ? AND pr_number = ?`
      ).get('laceyenterprises/agent-os', prNumber);
      assert.equal(row.rereview_requested_at, old);
      assert.equal(row.rereview_reason, reason);
    } finally {
      db.close();
    }

    const wake = JSON.parse(readFileSync(join(root, 'data', 'watcher-wake.json'), 'utf8'));
    assert.equal(wake.reason, 'stuck-rereview-watchdog');
    assert.equal(wake.pr_number, prNumber);
    assert.equal(wake.head_sha, head);
  }
});

test('--apply leaves failed pending rows to terminal-failure finalization', async (t) => {
  const root = makeRoot(t);
  const old = '2026-05-29T22:00:00.000Z';
  seedReviewedPRsRow(root, {
    rereview_requested_at: old,
    rereview_reason: 'worker requested rereview',
    last_attempted_at: '2026-05-29T22:01:00.000Z',
    review_attempts: 3,
    reviewer_head_sha: 'failed-head',
    failed_at: '2026-05-29T22:02:00.000Z',
  });
  seedCompletedJob(root, { completedAt: old, reReviewRequested: true });
  seedReviewerPass(root, {
    status: 'failed',
    head_sha: 'failed-head',
    gh_comment_id: null,
    verdict: null,
    body_md: null,
  });

  const readOnly = await runDiagnose(root, '--threshold-minutes', '5');
  assert.equal(readOnly.code, 4, `expected failed row to remain visible in read-only mode; got ${readOnly.code}`);
  const readOnlyPayload = JSON.parse(readOnly.stdout);
  assert.equal(readOnlyPayload.stuckCount, 1);

  const result = await runDiagnose(root, '--threshold-minutes', '5', '--apply');
  assert.equal(result.code, 0, `expected exit 0; got ${result.code}\nstderr:\n${result.stderr}`);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.stuckCount, 1);
  assert.equal(payload.appliedCount, 0);
  assert.equal(payload.skippedApplyCount, 1);
  assert.equal(payload.applyResults[0].reason, 'terminal-failure-evidence-present');

  const db = openReviewStateDb(root);
  try {
    const row = db.prepare(
      `SELECT review_attempts, rereview_requested_at, rereview_reason, failed_at, reviewer_head_sha
         FROM reviewed_prs
        WHERE repo = ? AND pr_number = ?`
    ).get('laceyenterprises/agent-os', 1000);
    assert.equal(row.review_attempts, 3);
    assert.equal(row.rereview_requested_at, old);
    assert.equal(row.rereview_reason, 'worker requested rereview');
    assert.equal(row.failed_at, '2026-05-29T22:02:00.000Z');
    assert.equal(row.reviewer_head_sha, 'failed-head');
  } finally {
    db.close();
  }
});

test('--apply preserves rereview_requested_at as the latency wait clock', async (t) => {
  const root = makeRoot(t);
  const old = '2026-05-29T22:00:00.000Z';
  seedReviewedPRsRow(root, {
    rereview_requested_at: old,
    rereview_reason: 'worker requested rereview',
    last_attempted_at: '2026-05-29T21:00:00.000Z',
    reviewer_head_sha: 'latency-head',
    revision_ref: 'latency-head',
  });
  seedCompletedJob(root, { completedAt: old, reReviewRequested: true });

  const db = openReviewStateDb(root);
  try {
    const results = applyStuckRereviewRows({
      db,
      rootDir: root,
      stuckRows: [{
        row: {
          repo: 'laceyenterprises/agent-os',
          pr_number: 1000,
          rereview_requested_at: old,
          reviewer_head_sha: 'latency-head',
          revision_ref: 'latency-head',
        },
      }],
      requestedAt: '2026-05-29T23:00:00.000Z',
      thresholdMs: 5 * 60_000,
    });
    assert.equal(results[0].applied, true);
  } finally {
    db.close();
  }

  const report = collectReviewLatencyReport({
    rootDir: root,
    since: '24h',
    now: () => new Date('2026-05-29T23:30:00.000Z'),
  });
  assert.equal(report.queue.oldest.waitingSince, old);
  assert.equal(report.queue.oldest.ageMs, 90 * 60 * 1000);
});

test('--apply backs off repeated watchdog re-arms per PR head', async (t) => {
  const root = makeRoot(t);
  const old = '2026-05-29T22:00:00.000Z';
  seedReviewedPRsRow(root, {
    rereview_requested_at: old,
    rereview_reason: 'worker requested rereview',
    last_attempted_at: '2026-05-29T21:00:00.000Z',
    reviewer_head_sha: 'same-head',
    revision_ref: 'same-head',
  });
  seedCompletedJob(root, { completedAt: old, reReviewRequested: true });

  const first = await runDiagnose(root, '--threshold-minutes', '5', '--apply');
  assert.equal(first.code, 0, `expected first apply exit 0; got ${first.code}\nstderr:\n${first.stderr}`);

  const db = openReviewStateDb(root);
  try {
    db.prepare(
      `UPDATE reviewed_prs
          SET rereview_requested_at = ?, last_attempted_at = ?
        WHERE repo = ? AND pr_number = ?`
    ).run(old, '2026-05-29T21:00:00.000Z', 'laceyenterprises/agent-os', 1000);
  } finally {
    db.close();
  }

  const second = await runDiagnose(root, '--threshold-minutes', '5', '--apply');
  assert.equal(second.code, 0, `expected backoff skip exit 0; got ${second.code}\nstderr:\n${second.stderr}`);
  const payload = JSON.parse(second.stdout);
  assert.equal(payload.stuckCount, 1);
  assert.equal(payload.appliedCount, 0);
  assert.equal(payload.skippedApplyCount, 1);
  assert.equal(payload.failedApplyCount, 0);
  assert.equal(payload.applyResults[0].reason, 'watchdog-rearm-backoff-active');
});

test('--apply stops re-arming after the per-head watchdog cap', async (t) => {
  const root = makeRoot(t);
  const old = '2026-05-29T22:00:00.000Z';
  const recentAppliedAt = new Date(Date.now() - 60_000).toISOString();
  const recentNextEligibleAt = new Date(Date.now() + 60_000).toISOString();
  seedReviewedPRsRow(root, {
    rereview_requested_at: old,
    rereview_reason: 'worker requested rereview',
    last_attempted_at: '2026-05-29T21:00:00.000Z',
    reviewer_head_sha: 'capped-head',
    revision_ref: 'capped-head',
  });
  seedCompletedJob(root, { completedAt: old, reReviewRequested: true });
  writeFileSync(
    join(root, 'data', 'follow-up-jobs', 'stuck-rereview-watchdog.json'),
    JSON.stringify({
      entries: {
        'laceyenterprises/agent-os#1000@capped-head': {
          repo: 'laceyenterprises/agent-os',
          prNumber: 1000,
          head: 'capped-head',
          attempts: 3,
          lastAppliedAt: recentAppliedAt,
          nextEligibleAt: recentNextEligibleAt,
        },
      },
    }, null, 2),
    'utf8'
  );

  const result = await runDiagnose(root, '--threshold-minutes', '5', '--apply');
  assert.equal(result.code, 0, `expected cap exhaustion to skip with exit 0; got ${result.code}`);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.stuckCount, 1);
  assert.equal(payload.appliedCount, 0);
  assert.equal(payload.skippedApplyCount, 1);
  assert.equal(payload.failedApplyCount, 0);
  assert.equal(payload.applyResults[0].reason, 'watchdog-rearm-cap-exhausted');

  const db = openReviewStateDb(root);
  try {
    const row = db.prepare(
      `SELECT rereview_requested_at, rereview_reason
         FROM reviewed_prs
        WHERE repo = ? AND pr_number = ?`
    ).get('laceyenterprises/agent-os', 1000);
    assert.equal(row.rereview_requested_at, old);
    assert.equal(row.rereview_reason, 'worker requested rereview');
  } finally {
    db.close();
  }
});

test('--apply delegates the terminal PR decision to the watcher claim guard', async (t) => {
  // `reviewed_prs.pr_state` is a locally cached value the
  // `adversarial-pipeline.no-action-on-terminal-pr` scars record as unreliable
  // in both directions, so it can serve a merged PR as `open`. This pins the
  // contract that makes that safe here: for a stale-`open` row the watchdog's
  // ENTIRE effect is a watcher wake — it mutates no `reviewed_prs` column and
  // spawns nothing — and the per-(repo, pr, head) re-arm budget bounds how many
  // wakes a stale-open row can ever burn. The authoritative-live merged/closed
  // decision stays with the watcher's claim guard.
  const root = makeRoot(t);
  const old = '2026-05-29T22:00:00.000Z';
  // Locally `open`, but the PR is actually terminal upstream. The watchdog has
  // no live view and must not try to make that call.
  seedReviewedPRsRow(root, {
    pr_state: 'open',
    rereview_requested_at: old,
    rereview_reason: 'auto-refresh: posted review on stale head',
    last_attempted_at: '2026-05-29T21:00:00.000Z',
    reviewer_head_sha: 'stale-open-head',
    revision_ref: 'stale-open-head',
  });
  seedCompletedJob(root, { completedAt: old, reReviewRequested: true });

  const readRow = () => {
    const db = openReviewStateDb(root);
    try {
      return db.prepare(
        `SELECT repo, pr_number, reviewed_at, reviewer, pr_state, review_status, review_attempts,
                last_attempted_at, posted_at, rereview_requested_at, rereview_reason,
                reviewer_head_sha, revision_ref, failed_at
           FROM reviewed_prs
          WHERE repo = ? AND pr_number = ?`
      ).get('laceyenterprises/agent-os', 1000);
    } finally {
      db.close();
    }
  };

  const before = readRow();
  const applied = await runDiagnose(root, '--threshold-minutes', '5', '--apply');
  assert.equal(applied.code, 0, `expected apply exit 0; got ${applied.code}\nstderr:\n${applied.stderr}`);
  const appliedPayload = JSON.parse(applied.stdout);
  assert.equal(appliedPayload.appliedCount, 1);
  assert.equal(appliedPayload.applyResults[0].wakeRequested, true);

  // The whole mutation surface is the wake file, never the review row.
  assert.deepEqual(readRow(), before);

  // Bounded: once the per-head cap is spent, a stale-open row stops costing
  // wakes instead of being re-armed forever.
  const state = JSON.parse(
    readFileSync(join(root, 'data', 'follow-up-jobs', 'stuck-rereview-watchdog.json'), 'utf8')
  );
  const key = 'laceyenterprises/agent-os#1000@stale-open-head';
  assert.equal(state.entries[key].attempts, 1);
  state.entries[key].attempts = 3;
  state.entries[key].nextEligibleAt = new Date(Date.now() - 60_000).toISOString();
  writeFileSync(
    join(root, 'data', 'follow-up-jobs', 'stuck-rereview-watchdog.json'),
    JSON.stringify(state, null, 2),
    'utf8'
  );

  const capped = await runDiagnose(root, '--threshold-minutes', '5', '--apply');
  assert.equal(capped.code, 0, `expected cap exhaustion exit 0; got ${capped.code}\nstderr:\n${capped.stderr}`);
  const cappedPayload = JSON.parse(capped.stdout);
  assert.equal(cappedPayload.appliedCount, 0);
  assert.equal(cappedPayload.skippedApplyCount, 1);
  assert.equal(cappedPayload.applyResults[0].reason, 'watchdog-rearm-cap-exhausted');
  assert.notEqual(cappedPayload.applyResults[0].wakeRequested, true);
  assert.deepEqual(readRow(), before);
});

test('--apply prunes stale watchdog state entries on write', async (t) => {
  const root = makeRoot(t);
  const old = '2026-05-29T22:00:00.000Z';
  seedReviewedPRsRow(root, {
    rereview_requested_at: old,
    rereview_reason: 'worker requested rereview',
    last_attempted_at: '2026-05-29T21:00:00.000Z',
    reviewer_head_sha: 'fresh-head',
    revision_ref: 'fresh-head',
  });
  seedCompletedJob(root, { completedAt: old, reReviewRequested: true });
  writeFileSync(
    join(root, 'data', 'follow-up-jobs', 'stuck-rereview-watchdog.json'),
    JSON.stringify({
      entries: {
        'laceyenterprises/agent-os#999@stale-head': {
          repo: 'laceyenterprises/agent-os',
          prNumber: 999,
          head: 'stale-head',
          attempts: 3,
          originalRequestedAt: '2026-05-01T00:00:00.000Z',
          lastAppliedAt: '2026-05-01T01:00:00.000Z',
          nextEligibleAt: '2026-05-01T01:05:00.000Z',
        },
      },
    }, null, 2),
    'utf8'
  );

  const db = openReviewStateDb(root);
  try {
    const results = applyStuckRereviewRows({
      db,
      rootDir: root,
      stuckRows: [{
        row: {
          repo: 'laceyenterprises/agent-os',
          pr_number: 1000,
          rereview_requested_at: old,
          reviewer_head_sha: 'fresh-head',
          revision_ref: 'fresh-head',
        },
      }],
      requestedAt: '2026-05-30T23:00:00.000Z',
      thresholdMs: 5 * 60_000,
    });
    assert.equal(results[0].applied, true);
  } finally {
    db.close();
  }

  const state = JSON.parse(readFileSync(join(root, 'data', 'follow-up-jobs', 'stuck-rereview-watchdog.json'), 'utf8'));
  assert.equal(state.entries['laceyenterprises/agent-os#999@stale-head'], undefined);
  assert.equal(state.entries['laceyenterprises/agent-os#1000@fresh-head'].attempts, 1);
});

test('--apply records backoff state when the watcher wake fails after eligibility check', async (t) => {
  const root = makeRoot(t);
  const old = '2026-05-29T22:00:00.000Z';
  seedReviewedPRsRow(root, {
    rereview_requested_at: old,
    rereview_reason: 'worker requested rereview',
    last_attempted_at: '2026-05-29T21:00:00.000Z',
    reviewer_head_sha: 'wake-failure-head',
    revision_ref: 'wake-failure-head',
  });
  seedCompletedJob(root, { completedAt: old, reReviewRequested: true });
  mkdirSync(join(root, 'data', 'watcher-wake.json'), { recursive: true });

  const db = openReviewStateDb(root);
  try {
    const results = applyStuckRereviewRows({
      db,
      rootDir: root,
      stuckRows: [{
        row: {
          repo: 'laceyenterprises/agent-os',
          pr_number: 1000,
          rereview_requested_at: old,
          rereview_reason: 'worker requested rereview',
          reviewer_head_sha: 'wake-failure-head',
          revision_ref: 'wake-failure-head',
        },
      }],
      requestedAt: '2026-05-29T23:00:00.000Z',
      thresholdMs: 5 * 60_000,
    });
    assert.equal(results[0].applied, false);
    assert.equal(results[0].reason, 'watcher-wake-failed');
    assert.equal(results[0].attempts, 1);
  } finally {
    db.close();
  }

  const state = JSON.parse(readFileSync(join(root, 'data', 'follow-up-jobs', 'stuck-rereview-watchdog.json'), 'utf8'));
  const entry = state.entries['laceyenterprises/agent-os#1000@wake-failure-head'];
  assert.equal(entry.attempts, 1);
  assert.equal(entry.lastWakeFailureAt, '2026-05-29T23:00:00.000Z');
  assert.ok(entry.nextEligibleAt);
});

test('apply treats a watcher claim race as a skip', async (t) => {
  const root = makeRoot(t);
  const old = '2026-05-29T22:00:00.000Z';
  seedReviewedPRsRow(root, {
    rereview_requested_at: old,
    rereview_reason: 'worker requested rereview',
    last_attempted_at: '2026-05-29T21:00:00.000Z',
    review_status: 'reviewing',
    reviewer_head_sha: 'claimed-head',
    revision_ref: 'claimed-head',
  });

  const db = openReviewStateDb(root);
  try {
    const results = applyStuckRereviewRows({
      db,
      rootDir: root,
      stuckRows: [{
        row: {
          repo: 'laceyenterprises/agent-os',
          pr_number: 1000,
          review_status: 'pending',
          rereview_requested_at: old,
          reviewer_head_sha: 'claimed-head',
          revision_ref: 'claimed-head',
        },
      }],
      requestedAt: '2026-05-29T23:00:00.000Z',
      thresholdMs: 5 * 60_000,
    });
    assert.equal(results.length, 1);
    assert.equal(results[0].applied, false);
    assert.equal(results[0].skipped, true);
    assert.equal(results[0].reason, 'review-in-flight');
  } finally {
    db.close();
  }
});

test('apply treats rereview CAS miss as a benign race', async (t) => {
  const root = makeRoot(t);
  const old = '2026-05-29T22:00:00.000Z';
  seedReviewedPRsRow(root, {
    rereview_requested_at: '2026-05-29T22:05:00.000Z',
    rereview_reason: 'worker requested rereview',
    last_attempted_at: '2026-05-29T21:00:00.000Z',
    reviewer_head_sha: 'cas-head',
    revision_ref: 'cas-head',
  });

  const db = openReviewStateDb(root);
  try {
    const results = applyStuckRereviewRows({
      db,
      rootDir: root,
      stuckRows: [{
        row: {
          repo: 'laceyenterprises/agent-os',
          pr_number: 1000,
          review_status: 'pending',
          rereview_requested_at: old,
          reviewer_head_sha: 'cas-head',
          revision_ref: 'cas-head',
        },
      }],
      requestedAt: '2026-05-29T23:00:00.000Z',
      thresholdMs: 5 * 60_000,
    });
    assert.equal(results.length, 1);
    assert.equal(results[0].applied, false);
    assert.equal(results[0].skipped, true);
    assert.equal(results[0].reason, 'rereview-cas-no-match');
  } finally {
    db.close();
  }
});

test('job buckets are scanned once per invocation, not once per candidate row', async (t) => {
  // `main()` is fully synchronous and the live `completed` bucket grows
  // monotonically, so a per-row directory scan costs
  // (candidate rows x bucket size) reads inside the daemon tick. The index is
  // built once from the candidate set; an indexed read must therefore answer
  // entirely from memory and never touch the job directories again.
  const root = makeRoot(t);
  const subjects = [
    { repo: 'laceyenterprises/agent-os', prNumber: 1000 },
    { repo: 'laceyenterprises/agent-os', prNumber: 1001 },
    { repo: 'laceyenterprises/adversarial-review', prNumber: 1000 },
  ];
  for (const subject of subjects) {
    seedCompletedJob(root, {
      repo: subject.repo,
      prNumber: subject.prNumber,
      revisionRef: `rev-${subject.repo.replace('/', '__')}-${subject.prNumber}`,
    });
  }
  // Unrelated bucket noise the index must ignore, mirroring the live bucket.
  seedCompletedJob(root, { repo: 'laceyenterprises/other', prNumber: 4242 });

  const index = buildFollowUpJobFilenameIndex({ rootDir: root, subjects });
  const completed = index.buckets.get('completed');
  assert.equal(completed.size, subjects.length, 'index groups exactly the requested subjects');
  assert.equal(completed.has('laceyenterprises__other-pr-4242-'), false);

  const manySubjects = Array.from({ length: 250 }, (_, i) => ({
    repo: 'laceyenterprises/agent-os',
    prNumber: 2000 + i,
  }));
  for (let i = 0; i < 500; i += 1) {
    seedCompletedJob(root, {
      repo: 'laceyenterprises/unrelated',
      prNumber: 5000 + i,
      revisionRef: `noise-${i}`,
    });
  }
  const originalStartsWith = String.prototype.startsWith;
  let startsWithCalls = 0;
  String.prototype.startsWith = function instrumentedStartsWith(...args) {
    startsWithCalls += 1;
    return originalStartsWith.apply(this, args);
  };
  try {
    buildFollowUpJobFilenameIndex({ rootDir: root, subjects: manySubjects });
  } finally {
    String.prototype.startsWith = originalStartsWith;
  }
  assert.equal(
    startsWithCalls,
    0,
    'index construction must not compare every bucket filename against every candidate prefix'
  );

  for (const subject of subjects) {
    const direct = readJobsForPR({ rootDir: root, ...subject });
    const indexed = readJobsForPR({ rootDir: root, ...subject, jobIndex: index });
    assert.deepEqual(indexed, direct, `indexed read must match the direct scan for ${subject.repo}#${subject.prNumber}`);
    assert.equal(indexed.latestJob.revisionRef, `rev-${subject.repo.replace('/', '__')}-${subject.prNumber}`);
  }

  // The load-bearing property: an indexed read does no directory listing of its
  // own. Add a newer matching job file AFTER the index was built — the direct
  // (unindexed) read rescans and sees it, the indexed read does not, which is
  // only possible if the per-row `readdirSync` is gone.
  writeFileSync(
    join(root, 'data', 'follow-up-jobs', 'completed',
      'laceyenterprises__agent-os-pr-1000-2026-05-30T09-00-00-000Z.json'),
    JSON.stringify({
      repo: 'laceyenterprises/agent-os',
      prNumber: 1000,
      status: 'completed',
      completedAt: '2026-05-30T09:00:00.000Z',
      revisionRef: 'rev-written-after-index',
      reReview: { requested: true, requestedAt: '2026-05-30T09:00:00.000Z', reason: 'fixture' },
    }, null, 2),
    'utf8'
  );
  const subject = subjects[0];
  assert.equal(
    readJobsForPR({ rootDir: root, ...subject }).latestJob.revisionRef,
    'rev-written-after-index',
    'the unindexed path rescans the bucket on every read'
  );
  assert.equal(
    readJobsForPR({ rootDir: root, ...subject, jobIndex: index }).latestJob.revisionRef,
    'rev-laceyenterprises__agent-os-1000',
    'the indexed path must answer from the single up-front listing, not a per-row rescan'
  );
});

test('an empty candidate set does not index any bucket', (t) => {
  const root = makeRoot(t);
  seedCompletedJob(root, { prNumber: 1000 });
  const index = buildFollowUpJobFilenameIndex({ rootDir: root, subjects: [] });
  assert.equal(index.buckets.size, 0);
});

test('hint surfaced when latest job is not completed', async (t) => {
  const root = makeRoot(t);
  const old = '2026-05-29T22:00:00.000Z';
  seedReviewedPRsRow(root, {
    rereview_requested_at: old,
    last_attempted_at: '2026-05-29T21:00:00.000Z',
  });
  // Put a job in pending (instead of completed) so the hint fires
  writeFileSync(
    join(root, 'data', 'follow-up-jobs', 'pending', 'laceyenterprises__agent-os-pr-1000-foo.json'),
    JSON.stringify({ repo: 'laceyenterprises/agent-os', prNumber: 1000, status: 'pending', createdAt: old }),
    'utf8'
  );
  const result = await runDiagnose(root, '--threshold-minutes', '5');
  assert.equal(result.code, 4);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.stuckCount, 1);
  assert.ok(payload.rows[0].classification.hints.some((h) => h.includes('latest job status=pending')));
});

test('1067-shaped fixture (the actual outage state) is classified stuck', async (t) => {
  // Reproduce the precise state observed on PR #1067 at 2026-05-30 02:00Z:
  //   review_status = 'pending'
  //   review_attempts = 1
  //   last_attempted_at = '23:21Z' (first-pass start)
  //   posted_at = NULL (cleared by requestReviewRereview)
  //   rereview_requested_at = '00:41Z' (after remediation)
  //   completed job with reReview.requested=true exists
  //   job revisionRef = old head SHA (worker pushed new commit)
  const root = makeRoot(t);
  seedReviewedPRsRow(root, {
    pr_number: 1067,
    review_status: 'pending',
    review_attempts: 1,
    last_attempted_at: '2026-05-29T23:21:27.559Z',
    posted_at: null,
    rereview_requested_at: '2026-05-30T00:41:06.559Z',
    reviewer_head_sha: '059a86483ea67fe4c42f96e0690d5d247755113a',
  });
  seedCompletedJob(root, {
    prNumber: 1067,
    completedAt: '2026-05-30T00:41:06.559Z',
    revisionRef: '059a86483ea67fe4c42f96e0690d5d247755113a',
    reReviewRequested: true,
  });
  const result = await runDiagnose(root, '--threshold-minutes', '5');
  assert.equal(result.code, 4);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.stuckCount, 1);
  const stuck = payload.rows[0];
  assert.equal(stuck.row.pr_number, 1067);
  assert.ok(stuck.classification.ageMinutes >= 5);
});

test('exits 2 when --pr is passed without --repo', async (t) => {
  const root = makeRoot(t);
  seedReviewedPRsRow(root, { rereview_requested_at: '2026-05-29T22:00:00.000Z' });
  const result = await runDiagnose(root, '--pr', '1067');
  assert.equal(result.code, 2);
  assert.match(result.stderr, /must be passed together/);
});

test('exits 2 when --pr is not a positive integer', async (t) => {
  const root = makeRoot(t);
  seedReviewedPRsRow(root, { rereview_requested_at: '2026-05-29T22:00:00.000Z' });
  const result = await runDiagnose(root, '--repo', 'laceyenterprises/agent-os', '--pr', 'abc');
  assert.equal(result.code, 2);
  assert.match(result.stderr, /positive integer/);
});

test('exits 2 when --threshold-minutes is negative', async (t) => {
  const root = makeRoot(t);
  seedReviewedPRsRow(root, { rereview_requested_at: '2026-05-29T22:00:00.000Z' });
  // Use '=' form so node:util parseArgs does not misread the leading '-'
  // as the start of another option.
  const result = await runDiagnose(root, '--threshold-minutes=-1');
  assert.equal(result.code, 2);
  assert.match(result.stderr, /non-negative finite number/);
});

test('--threshold-minutes 0 flags every pending rereview row (does not coerce to default)', async (t) => {
  const root = makeRoot(t);
  // rereview_requested_at is "now" so a default-of-5 threshold would treat
  // this as not-stuck; only an honored 0 threshold flags it.
  const now = new Date().toISOString();
  seedReviewedPRsRow(root, {
    rereview_requested_at: now,
    last_attempted_at: '2026-05-29T21:00:00.000Z',
  });
  const result = await runDiagnose(root, '--threshold-minutes', '0');
  assert.equal(result.code, 4, `expected exit 4 (stuck found); got ${result.code}\nstderr:\n${result.stderr}`);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.thresholdMinutes, 0);
  assert.equal(payload.stuckCount, 1);
});

test('exits 3 when reviews.db is missing', async (t) => {
  // Use a root with no DB seeded; the CLI must refuse to bootstrap one.
  const root = mkdtempSync(join(tmpdir(), 'diagnose-stuck-rereview-nodb-'));
  mkdirSync(join(root, 'data'), { recursive: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = await runDiagnose(root);
  assert.equal(result.code, 3);
  assert.match(result.stderr, /reviews\.db not found/);
});

test('readonly: diagnostic does not create reviews.db-wal or reviews.db-shm sidecars', async (t) => {
  const root = makeRoot(t);
  // Seed a fresh-pending row (no rereview_requested_at) so the SQL scan
  // returns zero candidates and the test focuses on the open-mode invariant
  // rather than the classification logic exercised elsewhere.
  seedReviewedPRsRow(root, { rereview_requested_at: null });
  // Pre-clean any WAL/SHM left by the seed open (better-sqlite3 closes them
  // when the writeable handle is closed in journal-mode=delete, but be
  // defensive in case the local sqlite is WAL-by-default).
  for (const sidecar of ['reviews.db-wal', 'reviews.db-shm']) {
    rmSync(join(root, 'data', sidecar), { force: true });
  }
  const result = await runDiagnose(root);
  assert.equal(result.code, 0, `expected exit 0; got ${result.code}\nstderr:\n${result.stderr}`);
  const { existsSync } = await import('node:fs');
  assert.equal(existsSync(join(root, 'data', 'reviews.db-wal')), false,
    'diagnostic must not create reviews.db-wal (would re-introduce the cross-user WAL footgun)');
  assert.equal(existsSync(join(root, 'data', 'reviews.db-shm')), false,
    'diagnostic must not create reviews.db-shm (would re-introduce the cross-user SHM footgun)');
});

test('parse-failed files are not surfaced for unrelated PRs', async (t) => {
  const root = makeRoot(t);
  seedReviewedPRsRow(root, {
    rereview_requested_at: '2026-05-29T22:00:00.000Z',
    last_attempted_at: '2026-05-29T21:00:00.000Z',
  });
  // Garbage file for an unrelated PR — its prefix should not match the
  // diagnostic's PR-1000 lookup, so it must not appear as a parse-failed hit.
  writeFileSync(
    join(root, 'data', 'follow-up-jobs', 'completed', 'laceyenterprises__agent-os-pr-9999-other.json'),
    'this is not valid json {{{',
    'utf8'
  );
  const result = await runDiagnose(root, '--threshold-minutes', '5');
  // The stuck row exists; we're checking that the unrelated parse-failed
  // does not bubble into its jobInfo report.
  assert.equal(result.code, 4);
  const payload = JSON.parse(result.stdout);
  const buckets = payload.rows[0].jobInfo.byBucket || {};
  for (const entries of Object.values(buckets)) {
    for (const entry of entries) {
      assert.notEqual(entry.error, 'parse-failed',
        'unrelated PR-9999 parse failure should not appear in PR-1000 diagnostic');
    }
  }
});

// The local watchdog requests the ledger/wake directly; GitHub label presence
// must never make another request a no-op (external label producers are separate).
test('CAPROUTE-01: watchdog request takes effect with retrigger-review already present', (t) => {
  const rootDir = makeRoot(t);
  const old = '2026-05-29T22:00:00.000Z';
  seedReviewedPRsRow(rootDir, { rereview_requested_at: old,
    rereview_reason: 'worker requested rereview', reviewer_head_sha: 'label-head', revision_ref: 'label-head' });
  const db = openReviewStateDb(rootDir);
  try {
    const results = applyStuckRereviewRows({ db, rootDir,
      stuckRows: [{ row: { repo: 'laceyenterprises/agent-os', pr_number: 1000,
        review_status: 'pending', rereview_requested_at: old,
        reviewer_head_sha: 'label-head', revision_ref: 'label-head', labels: ['retrigger-review'] } }],
      requestedAt: '2026-05-29T23:00:00.000Z', thresholdMs: 5 * 60_000 });
    assert.equal(results[0].applied, true);
    assert.equal(results[0].wakeRequested, true);
  } finally { db.close(); }
});

test('HOLDRELEASE-01: held watchdog passes spend no re-arm attempts or erase real failure evidence', t => {
  const rootDir = makeRoot(t);
  seedReviewedPRsRow(rootDir, { rereview_requested_at: '2026-10-11T10:00:00Z', revision_ref: 'same-head' });
  const db = openReviewStateDb(rootDir);
  try {
    db.prepare(`UPDATE reviewed_prs SET labels_json = '["no-merge-hold"]'`).run();
    const row = db.prepare('SELECT * FROM reviewed_prs').get();
    for (let i = 0; i < 6; i++) {
      const results = applyStuckRereviewRows({ db, rootDir, stuckRows: [{ row }], requestedAt: '2026-10-11T12:00:00Z', maxAttempts: 1 });
      assert.equal(results[0].reason, 'operator-hold');
    }
    db.prepare(`UPDATE reviewed_prs SET labels_json = '[]'`).run();
    const released = applyStuckRereviewRows({ db, rootDir, stuckRows: [{ row }], requestedAt: '2026-10-11T13:00:00Z', maxAttempts: 1 });
    assert.equal(released[0].attempts, 1);
    db.prepare(`UPDATE reviewed_prs SET failed_at = '2026-10-11T13:05:00Z'`).run();
    const failed = db.prepare('SELECT * FROM reviewed_prs').get();
    const blocked = applyStuckRereviewRows({ db, rootDir, stuckRows: [{ row: failed }], requestedAt: '2026-10-11T14:00:00Z' });
    assert.equal(blocked[0].reason, 'terminal-failure-evidence-present');
  } finally { db.close(); }
});

test('unavailable recovery diagnostics allow the apply command to continue', async t => {
  const root = makeRoot(t);
  seedReviewedPRsRow(root, { review_status: 'pending-upstream', failed_at: '2026-01-02T03:04:05.000Z' });
  writeFileSync(join(root, 'data', 'reviewer-credential-outages'), 'synthetic non-directory');
  const result = await runDiagnose(root, '--apply');
  assert.equal(result.code, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.reviewerRouteRecoveriesError, 'ENOTDIR');
  assert.deepEqual(report.applyResults.map(({ reason }) => reason), ['pending-upstream-diagnostic-only']);
});
