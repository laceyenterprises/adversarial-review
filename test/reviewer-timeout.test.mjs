import './helpers/load-aware-timeout-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AGY_PRINT_TIMEOUT_SUBPROCESS_SLACK_MS,
  AGY_CHUNK_TIMEOUT_CAP_MS,
  REVIEWER_PROCESS_SLACK_MS,
  resolveAgyChunkTimeoutCapMs,
  DEFAULT_AGY_PRINT_TIMEOUT_MS,
  DEFAULT_PROGRESS_TIMEOUT_MS,
  DEFAULT_FIRST_OUTPUT_TIMEOUT_MS,
  DEFAULT_REVIEWER_TIMEOUT_MS,
  resolveAgyPrintTimeoutMs,
  resolveAgyReviewerSubprocessTimeoutMs,
  resolveAgyChunkTimeoutPlan,
  resolveGeminiReviewerProcessTimeoutMs,
  resolveProgressTimeoutMs,
  resolveFirstOutputTimeoutMs,
  resolveNominalReviewerTimeoutMs,
  resolveReviewerTimeoutMs,
} from '../src/reviewer-timeout.mjs';
import { AgentOSConfigError } from '../src/config-loader.mjs';
import { resolveReviewerAbsoluteCeilingMs, usesStreamedReviewerCeiling } from '../src/reviewer-timeout-model.mjs';
import { MAX_TIMER_DELAY_MS } from '../src/load-aware-timeout.mjs';

test('WATCHERTIMER-01: scaled reviewer budgets plus slack stay timer-safe at saturation', () => {
  const env = {
    ADVERSARIAL_REVIEWER_TIMEOUT_MS: String(MAX_TIMER_DELAY_MS),
    ADVERSARIAL_REVIEW_GEMINI_ANTIGRAVITY_PRINT_TIMEOUT_MS: String(MAX_TIMER_DELAY_MS),
    ADVERSARIAL_REVIEW_AGY_CHUNK_TIMEOUT_CAP_MS: String(Number.MAX_SAFE_INTEGER),
  };
  assert.equal(resolveReviewerTimeoutMs(env), resolveReviewerAbsoluteCeilingMs(env));
  assert.equal(resolveAgyReviewerSubprocessTimeoutMs(env, {
    reviewerTimeoutMs: MAX_TIMER_DELAY_MS, printTimeoutMs: MAX_TIMER_DELAY_MS,
  }), resolveReviewerAbsoluteCeilingMs(env));
  assert.equal(resolveGeminiReviewerProcessTimeoutMs(env), resolveReviewerAbsoluteCeilingMs(env));
  const plan = resolveAgyChunkTimeoutPlan({ chunkCount: 1, env });
  assert.equal(plan.capMs, resolveReviewerAbsoluteCeilingMs(env));
  assert.ok(plan.requiredMs > plan.capMs);
  assert.equal(resolveGeminiReviewerProcessTimeoutMs(env, { plan }), resolveReviewerAbsoluteCeilingMs(env));
});

test('streamed reviewer model predicate is shared across lease and subprocess budgets', () => {
  assert.equal(usesStreamedReviewerCeiling('claude-sonnet-4'), true);
  assert.equal(usesStreamedReviewerCeiling('codex-gpt-5'), true);
  assert.equal(usesStreamedReviewerCeiling('gemini-2.5-pro'), false);
});

// Guards the subprocess timeout that protects spawnCaptured around the
// reviewer CLI calls. Raised 10m -> 20m on 2026-05-10 after PR #331 hit
// the 10m wall on a substantive spec diff. A future revert that drops
// it below 20m needs to fail this test, not silently shorten review
// budgets again. The progress timeout guards the separate no-output watchdog.
test('default reviewer timeout is 20 minutes', () => {
  assert.equal(DEFAULT_REVIEWER_TIMEOUT_MS, 20 * 60 * 1000);
});

test('resolveReviewerTimeoutMs falls back to default when env is unset', () => {
  assert.equal(resolveReviewerTimeoutMs({}), DEFAULT_REVIEWER_TIMEOUT_MS);
  assert.equal(resolveReviewerTimeoutMs({ ADVERSARIAL_REVIEWER_TIMEOUT_MS: '' }), DEFAULT_REVIEWER_TIMEOUT_MS);
});

test('resolveReviewerTimeoutMs honors a positive env override', () => {
  assert.equal(resolveReviewerTimeoutMs({ ADVERSARIAL_REVIEWER_TIMEOUT_MS: '60000' }), 60000);
  assert.equal(resolveReviewerTimeoutMs({ ADVERSARIAL_REVIEWER_TIMEOUT_MS: '1800000' }), 1800000);
});

test('resolveReviewerTimeoutMs falls back for integer non-positive overrides', () => {
  assert.equal(resolveReviewerTimeoutMs({ ADVERSARIAL_REVIEWER_TIMEOUT_MS: '0' }), DEFAULT_REVIEWER_TIMEOUT_MS);
  assert.equal(resolveReviewerTimeoutMs({ ADVERSARIAL_REVIEWER_TIMEOUT_MS: '-1000' }), DEFAULT_REVIEWER_TIMEOUT_MS);
});

test('resolveReviewerTimeoutMs fails loud for non-integer env overrides', () => {
  assert.throws(
    () => resolveReviewerTimeoutMs({ ADVERSARIAL_REVIEWER_TIMEOUT_MS: 'not-a-number' }),
    AgentOSConfigError
  );
  assert.throws(
    () => resolveReviewerTimeoutMs({ ADVERSARIAL_REVIEWER_TIMEOUT_MS: '120000.7' }),
    AgentOSConfigError
  );
});

test('default reviewer progress timeout is 15 minutes', () => {
  assert.equal(DEFAULT_PROGRESS_TIMEOUT_MS, 15 * 60 * 1000);
});

// The default is OFF, and that is load-bearing. The cli-direct reviewers are
// non-streaming (`claude --print --output-format json` writes one document at the
// end of the turn), so a first-output deadline armed by default would cap every
// healthy review instead of bounding a wedged launch — the behaviour this PR's
// review blocked on. Enabling it is an opt-in for streaming reviewers only.
test('Claude first-output deadline is disabled by default and opt-in configurable', () => {
  assert.equal(DEFAULT_FIRST_OUTPUT_TIMEOUT_MS, 0);
  assert.equal(resolveFirstOutputTimeoutMs({}), 0);
  assert.equal(resolveFirstOutputTimeoutMs({
    ADVERSARIAL_REVIEWER_FIRST_OUTPUT_TIMEOUT_MS: '45000',
  }), 45_000);
  // An explicit 0 must survive the positive-int guard rather than falling back.
  assert.equal(resolveFirstOutputTimeoutMs({
    ADVERSARIAL_REVIEWER_FIRST_OUTPUT_TIMEOUT_MS: '0',
  }), 0);
});

test('resolveProgressTimeoutMs follows the reviewer env override parser shape', () => {
  assert.equal(resolveProgressTimeoutMs({}), DEFAULT_PROGRESS_TIMEOUT_MS);
  assert.equal(resolveProgressTimeoutMs({ ADVERSARIAL_REVIEWER_PROGRESS_TIMEOUT_MS: '2500' }), 2500);
  // ONS-07: an empty env value is absent (Compose ${VAR:-}), as in Python.
  assert.equal(resolveProgressTimeoutMs({ ADVERSARIAL_REVIEWER_PROGRESS_TIMEOUT_MS: '' }), DEFAULT_PROGRESS_TIMEOUT_MS);
  assert.throws(
    () => resolveProgressTimeoutMs({ ADVERSARIAL_REVIEWER_PROGRESS_TIMEOUT_MS: '2500.9' }),
    AgentOSConfigError
  );
  assert.throws(
    () => resolveProgressTimeoutMs({ ADVERSARIAL_REVIEWER_PROGRESS_TIMEOUT_MS: '0' }),
    AgentOSConfigError
  );
  assert.throws(
    () => resolveProgressTimeoutMs({ ADVERSARIAL_REVIEWER_PROGRESS_TIMEOUT_MS: 'nope' }),
    AgentOSConfigError
  );
});

test('default agy print timeout is independent of shared reviewer timeout', () => {
  assert.equal(DEFAULT_AGY_PRINT_TIMEOUT_MS, 19 * 60 * 1000);
  assert.equal(resolveAgyPrintTimeoutMs({}), DEFAULT_AGY_PRINT_TIMEOUT_MS);
  assert.equal(
    resolveAgyPrintTimeoutMs({ AGENT_OS_REVIEWER_GEMINI_ANTIGRAVITY_PRINT_TIMEOUT_MS: '1500000' }),
    1_500_000,
  );
  assert.equal(
    resolveAgyPrintTimeoutMs({ ADVERSARIAL_REVIEW_GEMINI_ANTIGRAVITY_PRINT_TIMEOUT_MS: '1250000' }),
    1_250_000,
  );
});

test('agy reviewer subprocess timeout is never shorter than agy print timeout', () => {
  assert.equal(AGY_PRINT_TIMEOUT_SUBPROCESS_SLACK_MS, 30_000);
  assert.equal(
    resolveAgyReviewerSubprocessTimeoutMs(
      { AGENT_OS_REVIEWER_GEMINI_ANTIGRAVITY_PRINT_TIMEOUT_MS: '1500000' },
      { reviewerTimeoutMs: DEFAULT_REVIEWER_TIMEOUT_MS },
    ),
    1_530_000,
  );
  assert.equal(
    resolveAgyReviewerSubprocessTimeoutMs(
      { AGENT_OS_REVIEWER_GEMINI_ANTIGRAVITY_PRINT_TIMEOUT_MS: '60000' },
      { reviewerTimeoutMs: DEFAULT_REVIEWER_TIMEOUT_MS },
    ),
    DEFAULT_REVIEWER_TIMEOUT_MS,
  );
});

import Database from 'better-sqlite3';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ensureReviewStateSchema } from '../src/review-state.mjs';
import {
  pageOverduePendingReviews,
  POSTED_REVIEW_ARTIFACT_RECOVERY_CLASS,
  reapRunningPassTimeouts,
} from '../src/reviewer-pass-reaper.mjs';
import { reapStaleRunningReviewerPasses } from '../src/recovery-reaper.mjs';
import { observeTtmReviewLane } from '../src/ttm-owner.mjs';
import { noProgressLaneFilePath, recordNoProgressLaneRun } from '../src/watcher-no-progress-lane.mjs';
import { reserveRepairEpoch } from '../src/repair-epochs.mjs';
import { readCascadeState } from '../src/reviewer-cascade.mjs';
import { DEFAULT_REVIEWER_LEASE_RECOVERY_MAX_ATTEMPTS } from '../src/reviewer-lease.mjs';
import { recordReviewerPassProgress } from '../src/reviewer-pass-tokens.mjs';
import { writeReviewerRunRecord } from '../src/adapters/reviewer-runtime/run-state.mjs';
import { inFlightReviewerSessions } from '../src/reviewer-session-registry.mjs';

function setupDb() {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'reviewer-timeout-'));
  mkdirSync(path.join(rootDir, 'data'), { recursive: true });
  const db = new Database(path.join(rootDir, 'data', 'reviews.db'));
  ensureReviewStateSchema(db);
  return { rootDir, db };
}

test('boot preserves claim evidence and one ceiling sweep rearms both heads', t => {
  const { rootDir, db } = setupDb();
  t.after(() => { db.close(); rmSync(rootDir, { recursive: true, force: true }); });
  const startedAt = '2026-01-01T00:00:00.000Z';
  const now = new Date('2026-01-01T08:00:00.000Z');
  const log = { log() {}, warn() {}, error: error => assert.fail(String(error)) };
  for (const [pr, head, reviewer] of [[1, 'a'.repeat(40), 'codex'], [2, 'b'.repeat(40), 'claude']]) {
    db.prepare(`INSERT INTO reviewed_prs
      (repo, pr_number, reviewed_at, reviewer, review_status, revision_ref, reviewer_head_sha,
       reviewer_session_uuid, reviewer_started_at, review_attempts)
      VALUES ('test/repo', ?, ?, ?, 'reviewing', ?, ?, ?, ?, 1)`)
      .run(pr, startedAt, reviewer, head, head, `session-${pr}`, startedAt);
    db.prepare(`INSERT INTO reviewer_passes
      (repo, pr_number, attempt_number, reviewer_class, pass_kind, started_at, status, head_sha, metadata_json)
      VALUES ('test/repo', ?, 2, ?, 'rereview', ?, 'running', ?, ?)`)
      .run(pr, reviewer, startedAt, head, JSON.stringify({ reviewerSessionUuid: `session-${pr}`, lastProgressAt: startedAt }));
  }
  db.prepare(`INSERT INTO reviewer_passes
    (repo, pr_number, attempt_number, reviewer_class, pass_kind, started_at, ended_at, status, verdict, head_sha, gh_comment_id)
    VALUES ('test/repo', 2, 1, 'gemini', 'first-pass', ?, ?, 'completed', 'comment-only', ?, '123')`)
    .run(startedAt, startedAt, 'b'.repeat(40));
  assert.equal(reapStaleRunningReviewerPasses({ db, now: now.toISOString(), logger: log }).reaped, 0);
  assert.deepEqual(reapStaleRunningReviewerPasses({ db, now: now.toISOString(), logger: log }).passes, []);
  const result = reapRunningPassTimeouts({ db, rootDir, now: () => now, log });
  assert.equal(result.reaped, 2);
  assert.equal(result.reviewClaimsReleased, 2);
  const failed = db.prepare(`SELECT json_extract(metadata_json, '$.failureReason') AS reason
    FROM reviewer_passes WHERE status = 'failed'`).all();
  assert.deepEqual(failed.map(row => row.reason), ['reviewer-ceiling', 'reviewer-ceiling']);
  assert.deepEqual(db.prepare('SELECT review_status FROM reviewed_prs ORDER BY pr_number').pluck().all(),
    ['pending-upstream', 'pending-upstream']);
  assert.equal(db.prepare(`SELECT COUNT(*) FROM reviewer_passes WHERE status = 'completed' AND verdict = 'comment-only'`).pluck().get(), 1);
});

test('the age sweep abandons only stale passes with a proven session mismatch on an active claim', t => {
  const { rootDir, db } = setupDb();
  t.after(() => { db.close(); rmSync(rootDir, { recursive: true, force: true }); });
  const startedAt = '2026-01-01T00:00:00.000Z';
  db.prepare(`INSERT INTO reviewed_prs
    (repo, pr_number, reviewed_at, reviewer, review_status, reviewer_session_uuid)
    VALUES ('test/repo', 1, ?, 'codex', 'reviewing', 'current')`).run(startedAt);
  const insert = db.prepare(`INSERT INTO reviewer_passes
    (repo, pr_number, attempt_number, reviewer_class, pass_kind, started_at, status, metadata_json, gh_comment_id)
    VALUES ('test/repo', 1, ?, 'codex', 'first-pass', ?, 'running', ?, ?)`);
  insert.run(1, startedAt, '{"reviewerSessionUuid":"previous"}', null);
  insert.run(2, startedAt, '{"reviewerSessionUuid":"previous"}', '123');
  insert.run(3, startedAt, '{', null);
  insert.run(4, startedAt, '{"reviewerSessionUuid":"current"}', null);
  const result = reapStaleRunningReviewerPasses({ db, now: '2026-01-01T08:00:00.000Z',
    thresholdMs: 60_000, logger: { warn() {} } });
  assert.equal(result.reaped, 1);
  assert.deepEqual(result.passes.map(pass => pass.attempt_number), [1]);
  assert.deepEqual(db.prepare('SELECT status FROM reviewer_passes ORDER BY attempt_number').pluck().all(),
    ['abandoned', 'running', 'running', 'running']);
  assert.equal(db.prepare('SELECT review_status FROM reviewed_prs').pluck().get(), 'reviewing');
});

test('overdue pending review alerts use the head-scoped progress event and exclude running passes', async t => {
  const { rootDir, db } = setupDb();
  t.after(() => { db.close(); rmSync(rootDir, { recursive: true, force: true }); });
  const head = 'a'.repeat(40);
  const startedAt = '2026-01-01T00:00:00.000Z';
  const insert = db.prepare(`INSERT INTO reviewed_prs
    (repo, pr_number, reviewed_at, reviewer, review_status, revision_ref)
    VALUES ('test/repo', ?, ?, 'codex', 'pending', ?)`);
  insert.run(1, startedAt, head);
  insert.run(2, startedAt, head);
  insert.run(3, '2026-01-01T00:04:30.000Z', head);
  db.prepare(`INSERT INTO reviewer_passes
    (repo, pr_number, attempt_number, reviewer_class, pass_kind, started_at, status, head_sha)
    VALUES ('test/repo', 2, 1, 'codex', 'first-pass', ?, 'running', ?)`).run(startedAt, head);
  const alerts = [];
  const options = {
    db, rootDir, repos: ['test/repo'], now: Date.parse('2026-01-01T00:05:00.000Z'),
    readLivePr: async () => null,
    deliverAlert: async (_, alert) => alerts.push(alert),
  };
  await pageOverduePendingReviews(options);
  // Any read of this receipted head's lane now produces a read warning.
  mkdirSync(noProgressLaneFilePath(rootDir, { repo: 'test/repo', prNumber: 1 }), { recursive: true });
  const warnings = [];
  await pageOverduePendingReviews({ ...options, log: { warn: message => warnings.push(message) } });
  assert.deepEqual(warnings, []);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].event, 'adversarial_review.pr_progress_stalled');
  const { repo, prNumber, headSha, flags } = alerts[0].payload;
  assert.deepEqual({ repo, prNumber, headSha }, { repo: 'test/repo', prNumber: 1, headSha: head });
  assert.equal(flags[0].details.deadlineAt, '2026-01-01T00:05:00.000Z');
});

test('pending pager reserves receipts for overdue reviewer-owned heads', async t => {
  const { rootDir, db } = setupDb();
  t.after(() => { db.close(); rmSync(rootDir, { recursive: true, force: true }); });
  const repo = 'test/repo';
  const headSha = 'a'.repeat(40);
  const oldHead = 'b'.repeat(40);
  const startedAt = '2026-01-01T00:00:00.000Z';
  const requeuedAt = '2026-01-01T00:04:30.000Z';
  const insert = db.prepare(`INSERT INTO reviewed_prs
    (repo, pr_number, reviewed_at, reviewer, review_status, revision_ref, head_wait_started_at, failed_at, labels_json)
    VALUES (?, ?, ?, 'codex', 'pending-upstream', ?, ?, ?, ?)`);
  insert.run(repo, 1, startedAt, headSha, startedAt, requeuedAt, null);
  insert.run(repo, 2, startedAt, headSha, startedAt, null, null);
  insert.run(repo, 3, startedAt, headSha, startedAt, null, null);
  insert.run(repo, 4, startedAt, headSha, startedAt, null, '["no-merge-hold"]');
  insert.run(repo, 5, startedAt, headSha, startedAt, null, null);
  observeTtmReviewLane(db, { repo, prNumber: 2, headSha, suppressed: true, observedAt: startedAt });
  observeTtmReviewLane(db, { repo, prNumber: 5, headSha: oldHead, suppressed: true, observedAt: startedAt });
  recordNoProgressLaneRun(rootDir, { repo, prNumber: 3 }, {
    headSha, fingerprint: 'pending', nextAction: { head: headSha, actor: 'remediator', action: 'remediate' },
  });
  const alerts = [];
  const options = { db, rootDir, repos: [repo], readLivePr: async () => null, deliverAlert: async (_, alert) => alerts.push(alert.payload.prNumber) };
  const receipts = db.prepare('SELECT pr_number FROM ttm_stuck_pages ORDER BY pr_number').pluck();
  await pageOverduePendingReviews({ ...options, now: Date.parse('2026-01-01T00:05:00.000Z') });
  assert.deepEqual(alerts, [5]);
  assert.deepEqual(receipts.all(), [5]);
  await pageOverduePendingReviews({ ...options, now: Date.parse('2026-01-01T00:09:30.000Z') });
  assert.deepEqual(alerts, [5, 1]);
  assert.deepEqual(receipts.all(), [1, 5]);
});

test('pending pager respects release time, quota resets and repair custody', async t => {
  const { rootDir, db } = setupDb();
  t.after(() => { db.close(); rmSync(rootDir, { recursive: true, force: true }); });
  const repo = 'test/repo';
  const headSha = 'a'.repeat(40);
  const startedAt = '2026-01-01T00:00:00.000Z';
  const releasedAt = '2026-01-01T00:20:00.000Z';
  const quotaResetAt = '2026-01-01T03:20:00.000Z';
  const insert = db.prepare(`INSERT INTO reviewed_prs
    (repo, pr_number, reviewed_at, reviewer, review_status, revision_ref, last_attempted_at, failed_at, quota_reset_at_utc)
    VALUES (?, ?, ?, 'codex', ?, ?, ?, ?, ?)`);
  insert.run(repo, 1, startedAt, 'pending', headSha, startedAt, releasedAt, null);
  insert.run(repo, 2, startedAt, 'pending', headSha, startedAt, releasedAt, quotaResetAt);
  insert.run(repo, 3, startedAt, 'pending-upstream', headSha, startedAt, releasedAt, quotaResetAt);
  insert.run(repo, 4, startedAt, 'pending', headSha, startedAt, null, null);
  assert.equal(reserveRepairEpoch({ rootDir, repo, prNumber: 4, headSha, ownerKey: 'repair-4',
    cause: 'conflict', now: startedAt }).ok, true);
  const alerts = [];
  const options = { db, rootDir, repos: [repo], readLivePr: async () => null, deliverAlert: async (_, alert) => alerts.push(alert.payload.prNumber) };
  await pageOverduePendingReviews({ ...options, now: Date.parse(releasedAt) });
  const receipts = db.prepare('SELECT pr_number FROM ttm_stuck_pages ORDER BY pr_number').pluck();
  assert.deepEqual(alerts, []);
  assert.deepEqual(receipts.all(), []);
  await pageOverduePendingReviews({ ...options, now: Date.parse('2026-01-01T00:25:00.000Z') });
  assert.deepEqual(alerts, [1]);
  assert.deepEqual(receipts.all(), [1]);
  await pageOverduePendingReviews({ ...options, now: Date.parse(quotaResetAt) });
  assert.deepEqual(alerts, [1]);
  assert.deepEqual(receipts.all(), [1]);
  await pageOverduePendingReviews({ ...options, now: Date.parse(quotaResetAt) + 5 * 60_000 });
  assert.deepEqual(alerts, [1, 2, 3]);
  assert.deepEqual(receipts.all(), [1, 2, 3]);
});

test('pass heartbeat persists at most once per 30 seconds for its claimed session', () => {
  const { rootDir, db } = setupDb();
  try {
    db.prepare(`INSERT INTO reviewer_passes
      (repo, pr_number, attempt_number, reviewer_class, pass_kind, started_at, status, metadata_json)
      VALUES (?, 900, 1, 'claude', 'first-pass', ?, 'running', ?)`)
      .run('laceyenterprises/agent-os', '2026-09-27T00:00:00.000Z',
        JSON.stringify({ reviewerSessionUuid: 'session-900' }));
    const progress = (at, reviewerSessionUuid = 'session-900') => recordReviewerPassProgress(rootDir, {
      repo: 'laceyenterprises/agent-os', prNumber: 900, attemptNumber: 1, passKind: 'first-pass',
      reviewerSessionUuid, changedLines: 120, effort: 'xhigh', at,
    });
    assert.equal(progress('2026-09-27T00:00:01.000Z'), true);
    assert.equal(progress('2026-09-27T00:00:20.000Z'), false);
    assert.equal(progress('2026-09-27T00:00:35.000Z', 'other-session'), false);
    assert.equal(progress('2026-09-27T00:00:35.000Z'), true);
    const metadata = JSON.parse(db.prepare(`SELECT metadata_json FROM reviewer_passes WHERE pr_number = 900`).get().metadata_json);
    assert.equal(metadata.lastProgressAt, '2026-09-27T00:00:35.000Z');
    assert.equal(metadata.changedLines, 120);
    assert.equal(metadata.reasoningEffort, 'xhigh');
  } finally { db.close(); rmSync(rootDir, { recursive: true, force: true }); }
});

test('heartbeat keeps a 90-minute review running', () => {
  const { rootDir, db } = setupDb();
  try {
    const nowMs = Date.now();
    const startedMs = nowMs - 90 * 60_000;
    db.prepare(`INSERT INTO reviewer_passes
      (repo, pr_number, attempt_number, reviewer_class, pass_kind, started_at, status, metadata_json)
      VALUES (?, 901, 1, 'claude', 'first-pass', ?, 'running', ?)`).run(
      'laceyenterprises/agent-os', new Date(startedMs).toISOString(),
      JSON.stringify({ heartbeatSupported: true, changedLines: 1000, reasoningEffort: 'xhigh',
        lastProgressAt: new Date(startedMs).toISOString() })
    );
    for (let minute = 1; minute <= 90; minute++) {
      const tickMs = startedMs + minute * 60_000;
      recordReviewerPassProgress(rootDir, { repo: 'laceyenterprises/agent-os', prNumber: 901,
        attemptNumber: 1, passKind: 'first-pass', changedLines: 1000, effort: 'xhigh',
        at: new Date(tickMs).toISOString() });
      assert.equal(reapRunningPassTimeouts({ db, rootDir, now: () => new Date(tickMs) }).reaped, 0);
    }
  } finally { db.close(); rmSync(rootDir, { recursive: true, force: true }); }
});

test('heartbeat silence and scaled ceiling produce distinct reaper reasons', () => {
  const { rootDir, db } = setupDb();
  try {
    const nowMs = Date.now();
    const insert = db.prepare(`INSERT INTO reviewer_passes
      (repo, pr_number, attempt_number, reviewer_class, pass_kind, started_at, status, metadata_json)
      VALUES (?, ?, 1, 'claude', 'first-pass', ?, 'running', ?)`);
    insert.run('laceyenterprises/agent-os', 902, new Date(nowMs - 30 * 60_000).toISOString(),
      JSON.stringify({ heartbeatSupported: true, lastProgressAt: new Date(nowMs - 16 * 60_000).toISOString() }));
    insert.run('laceyenterprises/agent-os', 903, new Date(nowMs - 3 * 60 * 60_000 - 11 * 60_000).toISOString(),
      JSON.stringify({ heartbeatSupported: true, changedLines: 5000, reasoningEffort: 'xhigh',
        lastProgressAt: new Date(nowMs - 60_000).toISOString() }));
    assert.equal(reapRunningPassTimeouts({ db, rootDir, now: () => new Date(nowMs) }).reaped, 2);
    const reasons = db.prepare(`SELECT pr_number, metadata_json FROM reviewer_passes WHERE pr_number IN (902, 903) ORDER BY pr_number`).all();
    assert.deepEqual(reasons.map((row) => JSON.parse(row.metadata_json).failureReason),
      ['reviewer-stalled', 'reviewer-ceiling']);
  } finally { db.close(); rmSync(rootDir, { recursive: true, force: true }); }
});

test('dead reviewer process is reaped after reconciliation grace', () => {
  const { rootDir, db } = setupDb();
  try {
    const startedAt = new Date(Date.now() - 6 * 60_000).toISOString();
    db.prepare(`INSERT INTO reviewed_prs
      (repo, pr_number, reviewed_at, reviewer, pr_state, review_status,
       reviewer_session_uuid, reviewer_pgid, reviewer_started_at)
      VALUES (?, 904, ?, 'claude', 'open', 'reviewing', 'dead-904', 999999, ?)`)
      .run('laceyenterprises/agent-os', startedAt, startedAt);
    db.prepare(`INSERT INTO reviewer_passes
      (repo, pr_number, attempt_number, reviewer_class, pass_kind, started_at, status, metadata_json)
      VALUES (?, 904, 1, 'claude', 'first-pass', ?, 'running', ?)`)
      .run('laceyenterprises/agent-os', startedAt,
        JSON.stringify({ reviewerSessionUuid: 'dead-904', heartbeatSupported: true, lastProgressAt: startedAt }));
    assert.equal(reapRunningPassTimeouts({ db, rootDir, isReviewerAlive: () => false }).reaped, 0,
      'a dead reviewer stays claimable while posted-review reconciliation catches up');
    assert.equal(reapRunningPassTimeouts({ db, rootDir, isReviewerAlive: () => false,
      now: () => new Date(Date.now() + 55 * 60_000) }).reaped, 1);
    assert.equal(JSON.parse(db.prepare(`SELECT metadata_json FROM reviewer_passes WHERE pr_number = 904`).get().metadata_json).failureReason,
      'reviewer-dead');
  } finally { db.close(); rmSync(rootDir, { recursive: true, force: true }); }
});

test('failed reviewer session is reaped by exact run record after reconciliation grace', () => {
  const { rootDir, db } = setupDb();
  try {
    const startedAt = new Date(Date.now() - 61 * 60_000).toISOString();
    writeReviewerRunRecord(rootDir, { sessionUuid: 'terminal-905', state: 'failed', spawnedAt: startedAt });
    db.prepare(`INSERT INTO reviewer_passes
      (repo, pr_number, attempt_number, reviewer_class, pass_kind, started_at, status, metadata_json)
      VALUES (?, 905, 1, 'claude', 'first-pass', ?, 'running', ?)`)
      .run('laceyenterprises/agent-os', startedAt,
        JSON.stringify({ reviewerSessionUuid: 'terminal-905', heartbeatSupported: true, lastProgressAt: startedAt }));
    assert.equal(reapRunningPassTimeouts({ db, rootDir }).reaped, 1);
    assert.equal(JSON.parse(db.prepare(`SELECT metadata_json FROM reviewer_passes WHERE pr_number = 905`).get().metadata_json).failureReason,
      'reviewer-dead');
  } finally { db.close(); rmSync(rootDir, { recursive: true, force: true }); }
});

test('completed CLI run remains running while its watcher settles the review', () => {
  const { rootDir, db } = setupDb();
  const sessionUuid = 'settling-906';
  try {
    const startedAt = new Date(Date.now() - 20 * 60_000).toISOString();
    writeReviewerRunRecord(rootDir, { sessionUuid, state: 'completed', pgid: 999999,
      spawnedAt: startedAt, lastHeartbeatAt: new Date().toISOString() });
    db.prepare(`INSERT INTO reviewed_prs
      (repo, pr_number, reviewed_at, reviewer, pr_state, review_status,
       reviewer_session_uuid, reviewer_pgid, reviewer_started_at)
      VALUES (?, 906, ?, 'claude', 'open', 'reviewing', ?, 999999, ?)`)
      .run('laceyenterprises/agent-os', startedAt, sessionUuid, startedAt);
    db.prepare(`INSERT INTO reviewer_passes
      (repo, pr_number, attempt_number, reviewer_class, pass_kind, started_at, status, metadata_json)
      VALUES (?, 906, 1, 'claude', 'first-pass', ?, 'running', ?)`)
      .run('laceyenterprises/agent-os', startedAt,
        JSON.stringify({ reviewerSessionUuid: sessionUuid, heartbeatSupported: true,
          lastProgressAt: startedAt }));
    inFlightReviewerSessions.add(sessionUuid);
    assert.equal(reapRunningPassTimeouts({ db, rootDir, isReviewerAlive: () => false }).reaped, 0);
    inFlightReviewerSessions.delete(sessionUuid);
    assert.equal(reapRunningPassTimeouts({ db, rootDir, isReviewerAlive: () => false }).reaped, 0,
      'a bounced watcher also gives completed runs settlement grace');
    assert.equal(db.prepare(`SELECT review_status FROM reviewed_prs WHERE pr_number = 906`).get().review_status,
      'reviewing');
  } finally {
    inFlightReviewerSessions.delete(sessionUuid);
    db.close(); rmSync(rootDir, { recursive: true, force: true });
  }
});

test('live reviewer survives idle, ceiling and silent posting windows', () => {
  const { rootDir, db } = setupDb();
  try {
    const nowMs = Date.now();
    const startedAt = new Date(nowMs - 4 * 60 * 60_000).toISOString();
    db.prepare(`INSERT INTO reviewed_prs
      (repo, pr_number, reviewed_at, reviewer, pr_state, review_status,
       reviewer_session_uuid, reviewer_pgid, reviewer_started_at)
      VALUES (?, 907, ?, 'claude', 'open', 'reviewing', 'live-907', 12345, ?)`)
      .run('laceyenterprises/agent-os', startedAt, startedAt);
    db.prepare(`INSERT INTO reviewer_passes
      (repo, pr_number, attempt_number, reviewer_class, pass_kind, started_at, status, metadata_json)
      VALUES (?, 907, 1, 'claude', 'first-pass', ?, 'running', ?)`)
      .run('laceyenterprises/agent-os', startedAt,
        JSON.stringify({ reviewerSessionUuid: 'live-907', heartbeatSupported: true,
          lastProgressAt: new Date(nowMs - 2 * 60 * 60_000).toISOString() }));
    assert.equal(reapRunningPassTimeouts({ db, rootDir, isReviewerAlive: () => true,
      verifyReviewerIdentity: () => ({ match: true }) }).reaped, 0);
    assert.equal(db.prepare(`SELECT review_status FROM reviewed_prs WHERE pr_number = 907`).get().review_status,
      'reviewing');
  } finally { db.close(); rmSync(rootDir, { recursive: true, force: true }); }
});

test('unknown reviewer identity reaches the absolute ceiling backstop', () => {
  const { rootDir, db } = setupDb();
  try {
    const startedAt = new Date(Date.now() - 4 * 60 * 60_000).toISOString();
    db.prepare(`INSERT INTO reviewed_prs
      (repo, pr_number, reviewed_at, reviewer, pr_state, review_status,
       reviewer_session_uuid, reviewer_pgid, reviewer_started_at)
      VALUES (?, 908, ?, 'claude', 'open', 'reviewing', 'unknown-908', 12345, ?)`).run('laceyenterprises/agent-os', startedAt, startedAt);
    db.prepare(`INSERT INTO reviewer_passes
      (repo, pr_number, attempt_number, reviewer_class, pass_kind, started_at, status, metadata_json)
      VALUES (?, 908, 1, 'claude', 'first-pass', ?, 'running', ?)`).run('laceyenterprises/agent-os', startedAt,
        JSON.stringify({ reviewerSessionUuid: 'unknown-908', heartbeatSupported: true,
          lastProgressAt: new Date().toISOString() }));
    const result = reapRunningPassTimeouts({ db, rootDir, isReviewerAlive: () => true,
      verifyReviewerIdentity: () => ({ match: false }) });
    assert.equal(result.reaped, 1);
    assert.equal(JSON.parse(db.prepare(`SELECT metadata_json FROM reviewer_passes WHERE pr_number = 908`).get().metadata_json).failureReason,
      'reviewer-ceiling');
  } finally { db.close(); rmSync(rootDir, { recursive: true, force: true }); }
});

test('reapRunningPassTimeouts reaps a stuck running pass older than threshold', () => {
  const { rootDir, db } = setupDb();
  try {
    db.prepare(
      `INSERT INTO reviewer_passes (
         repo, pr_number, attempt_number, reviewer_class, pass_kind, started_at, status
       ) VALUES (?, ?, ?, ?, ?, datetime('now', '-3605 seconds'), 'running')`
    ).run('laceyenterprises/agent-os', 123, 1, 'codex', 'first-pass');

    const result = reapRunningPassTimeouts({ db, rootDir });
    assert.equal(result.reaped, 1);
    const repeated = reapRunningPassTimeouts({ db, rootDir });
    assert.equal(repeated.reaped, 0, 'a second sweep must not invent another recovery');

    const row = db.prepare(`SELECT status, metadata_json, ended_at FROM reviewer_passes WHERE pr_number = 123`).get();
    assert.equal(row.status, 'failed');
    assert.ok(row.ended_at);
    const metadata = JSON.parse(row.metadata_json);
    assert.equal(metadata.failureClass, 'reviewer-timeout');
    assert.equal(metadata.failureReason, 'running-pass-timeout-legacy');
    assert.equal(metadata.timeoutThresholdSeconds, 3600);
    const events = db.prepare(
      `SELECT event_type, reason FROM review_latency_events WHERE repo = ? AND pr_number = ?`
    ).all('laceyenterprises/agent-os', 123);
    assert.deepEqual(events, [{ event_type: 'reviewer_reaped', reason: 'running-pass-timeout-legacy' }]);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('reapRunningPassTimeouts completes stale running pass that already posted a GitHub review', () => {
  const { rootDir, db } = setupDb();
  try {
    const startedAt = new Date(Date.now() - 3_605_000).toISOString();
    const bodyCapturedAt = new Date(Date.now() - 3_500_000).toISOString();
    db.prepare(
      `INSERT INTO reviewed_prs (
         repo, pr_number, reviewed_at, reviewer, pr_state, review_status,
         review_attempts, failed_at, failure_message, quota_reset_at_utc,
         reviewer_session_uuid, reviewer_started_at, reviewer_head_sha,
         reviewer_lease_expires_at, infra_auto_recover_attempts
       ) VALUES (?, ?, ?, ?, 'open', 'reviewing', 0, ?, ?, ?, ?, ?, ?, ?, 1)`
    ).run(
      'laceyenterprises/agent-os',
      133,
      startedAt,
      'gemini',
      new Date(Date.now() - 1_000).toISOString(),
      'old failure',
      new Date(Date.now() + 60_000).toISOString(),
      'posted-session',
      startedAt,
      'posted-head',
      new Date(Date.now() + 60_000).toISOString()
    );
    db.prepare(
      `INSERT INTO reviewer_passes (
         repo, pr_number, attempt_number, reviewer_class, reviewer_model,
         pass_kind, started_at, status, head_sha, gh_comment_id,
         body_captured_at, verdict, metadata_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?)`
    ).run(
      'laceyenterprises/agent-os',
      133,
      1,
      'gemini',
      'gemini',
      'first-pass',
      startedAt,
      'posted-head',
      '5149385185',
      bodyCapturedAt,
      'comment-only',
      JSON.stringify({ reviewerSessionUuid: 'posted-session' })
    );

    const result = reapRunningPassTimeouts({ db, rootDir, log: { log() {}, warn() {}, error() {} } });
    assert.equal(result.reaped, 1);
    assert.equal(result.postedReviewArtifactsRecovered, 1);
    assert.equal(result.reviewClaimsReleased, 0);
    assert.equal(result.reviewClaimsFailed, 0);

    const pass = db.prepare(
      `SELECT status, ended_at, metadata_json FROM reviewer_passes WHERE pr_number = 133`
    ).get();
    assert.equal(pass.status, 'completed');
    assert.equal(pass.ended_at, bodyCapturedAt);
    assert.equal(JSON.parse(pass.metadata_json).recoveryClass, POSTED_REVIEW_ARTIFACT_RECOVERY_CLASS);

    const review = db.prepare(
      `SELECT review_status, posted_at, failed_at, failure_message, reviewer_lease_expires_at,
              quota_reset_at_utc, review_attempts, infra_auto_recover_attempts
         FROM reviewed_prs
        WHERE pr_number = 133`
    ).get();
    assert.equal(review.review_status, 'posted');
    assert.equal(review.posted_at, bodyCapturedAt);
    assert.equal(review.failed_at, null);
    assert.equal(review.failure_message, null);
    assert.equal(review.reviewer_lease_expires_at, null);
    assert.equal(review.quota_reset_at_utc, null);
    assert.equal(review.review_attempts, 1);
    assert.equal(review.infra_auto_recover_attempts, 0);
    const events = db.prepare(
      `SELECT event_type, reason FROM review_latency_events WHERE repo = ? AND pr_number = ?`
    ).all('laceyenterprises/agent-os', 133);
    assert.deepEqual(events, [{
      event_type: 'reviewer_reattached',
      reason: 'running-pass-had-github-review-artifact',
    }]);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('reapRunningPassTimeouts queues follow-up when recovering a posted GitHub review artifact', () => {
  const { rootDir, db } = setupDb();
  const wakes = [];
  try {
    const startedAt = new Date(Date.now() - 3_605_000).toISOString();
    const bodyCapturedAt = new Date(Date.now() - 3_500_000).toISOString();
    const reviewBody = [
      '## Adversarial Review — Gemini (gemini-reviewer-lacey)',
      '',
      '## Summary',
      'Recovered review body.',
      '',
      '## Blocking issues',
      '- Real bug requiring remediation.',
      '',
      '## Verdict',
      'Request changes',
    ].join('\n');
    db.prepare(
      `INSERT INTO reviewed_prs (
         repo, pr_number, reviewed_at, reviewer, pr_state, review_status,
         linear_ticket, review_attempts, reviewer_session_uuid, reviewer_started_at,
         reviewer_head_sha, reviewer_lease_expires_at, infra_auto_recover_attempts
       ) VALUES (?, ?, ?, ?, 'open', 'reviewing', ?, 0, ?, ?, ?, ?, 1)`
    ).run(
      'laceyenterprises/adversarial-review',
      1037,
      startedAt,
      'gemini',
      'DPA-01',
      'recovered-session',
      startedAt,
      'recovered-head',
      new Date(Date.now() + 60_000).toISOString()
    );
    db.prepare(
      `INSERT INTO reviewer_passes (
         repo, pr_number, attempt_number, reviewer_class, reviewer_model,
         pass_kind, started_at, status, head_sha, gh_comment_id,
         body_captured_at, verdict, body_md, metadata_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?)`
    ).run(
      'laceyenterprises/adversarial-review',
      1037,
      1,
      'gemini',
      'gemini',
      'first-pass',
      startedAt,
      'recovered-head',
      '5173111111',
      bodyCapturedAt,
      'request-changes',
      reviewBody,
      JSON.stringify({ reviewerSessionUuid: 'recovered-session', builderTag: 'codex' })
    );

    const result = reapRunningPassTimeouts({
      db,
      rootDir,
      log: { log() {}, warn() {}, error() {} },
      defaultBaseBranchByRepo: {
        'laceyenterprises/adversarial-review': 'stable',
      },
      resolveHandoffConfigImpl: () => ({ enabled: true, reviewToRemediation: true }),
      signalFollowUpDaemonWakeImpl: (payload) => {
        wakes.push(payload);
        return { wakePath: '/tmp/follow-up.wake' };
      },
    });
    assert.equal(result.reaped, 1);
    assert.equal(result.postedReviewArtifactsRecovered, 1);
    assert.equal(result.postedReviewArtifactFollowUpsQueued, 1);
    assert.equal(result.postedReviewArtifactFollowUpsSkipped, 0);
    assert.equal(result.postedReviewArtifactFollowUpsFailed, 0);

    const pendingDir = path.join(rootDir, 'data', 'follow-up-jobs', 'pending');
    const [jobName] = readdirSync(pendingDir).filter((name) => name.endsWith('.json'));
    assert.ok(jobName);
    const job = JSON.parse(readFileSync(path.join(pendingDir, jobName), 'utf8'));
    assert.equal(job.repo, 'laceyenterprises/adversarial-review');
    assert.equal(job.prNumber, 1037);
    assert.equal(job.baseBranch, 'stable');
    assert.equal(job.revisionRef, 'recovered-head');
    assert.equal(job.reviewerModel, 'gemini');
    assert.equal(job.builderTag, 'codex');
    assert.equal(job.linearTicketId, 'DPA-01');
    assert.equal(job.reviewBody, reviewBody);
    assert.equal(job.critical, true);
    assert.equal(job.trigger.type, 'github-review-posted');
    assert.equal(job.trigger.postedAt, bodyCapturedAt);
    assert.deepEqual(wakes, [{
      rootDir,
      reason: 'recovered-review-to-remediation',
      repo: 'laceyenterprises/adversarial-review',
      prNumber: 1037,
      headSha: 'recovered-head',
    }]);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('reapRunningPassTimeouts completes fresh running pass once a GitHub review is posted', () => {
  const { rootDir, db } = setupDb();
  try {
    const startedAt = new Date(Date.now() - 120_000).toISOString();
    const bodyCapturedAt = new Date(Date.now() - 30_000).toISOString();
    db.prepare(
      `INSERT INTO reviewed_prs (
         repo, pr_number, reviewed_at, reviewer, pr_state, review_status,
         review_attempts, failed_at, failure_message, quota_reset_at_utc,
         reviewer_session_uuid, reviewer_started_at, reviewer_head_sha,
         reviewer_lease_expires_at, infra_auto_recover_attempts
       ) VALUES (?, ?, ?, ?, 'open', 'reviewing', 0, ?, ?, ?, ?, ?, ?, ?, 1)`
    ).run(
      'laceyenterprises/agent-os',
      135,
      startedAt,
      'gemini',
      new Date(Date.now() - 1_000).toISOString(),
      'old failure',
      new Date(Date.now() + 60_000).toISOString(),
      'fresh-posted-session',
      startedAt,
      'fresh-posted-head',
      new Date(Date.now() + 60_000).toISOString()
    );
    db.prepare(
      `INSERT INTO reviewer_passes (
         repo, pr_number, attempt_number, reviewer_class, reviewer_model,
         pass_kind, started_at, status, head_sha, gh_comment_id,
         body_captured_at, verdict, metadata_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?)`
    ).run(
      'laceyenterprises/agent-os',
      135,
      1,
      'gemini',
      'gemini',
      'rereview',
      startedAt,
      'fresh-posted-head',
      '5149789325',
      bodyCapturedAt,
      'comment-only',
      JSON.stringify({ reviewerSessionUuid: 'fresh-posted-session' })
    );

    const result = reapRunningPassTimeouts({ db, rootDir, log: { log() {}, warn() {}, error() {} } });
    assert.equal(result.reaped, 1);
    assert.equal(result.postedReviewArtifactsRecovered, 1);

    const pass = db.prepare(
      `SELECT status, ended_at, metadata_json FROM reviewer_passes WHERE pr_number = 135`
    ).get();
    assert.equal(pass.status, 'completed');
    assert.equal(pass.ended_at, bodyCapturedAt);
    assert.equal(JSON.parse(pass.metadata_json).recoveryClass, POSTED_REVIEW_ARTIFACT_RECOVERY_CLASS);

    const review = db.prepare(
      `SELECT review_status, posted_at, failed_at, failure_message, reviewer_lease_expires_at,
              quota_reset_at_utc, review_attempts, infra_auto_recover_attempts
         FROM reviewed_prs
        WHERE pr_number = 135`
    ).get();
    assert.equal(review.review_status, 'posted');
    assert.equal(review.posted_at, bodyCapturedAt);
    assert.equal(review.failed_at, null);
    assert.equal(review.failure_message, null);
    assert.equal(review.reviewer_lease_expires_at, null);
    assert.equal(review.quota_reset_at_utc, null);
    assert.equal(review.review_attempts, 1);
    assert.equal(review.infra_auto_recover_attempts, 0);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('reapRunningPassTimeouts does not overwrite a newer active review claim for posted stale pass', () => {
  const { rootDir, db } = setupDb();
  try {
    const staleStartedAt = new Date(Date.now() - 3_605_000).toISOString();
    const activeStartedAt = new Date(Date.now() - 30_000).toISOString();
    const bodyCapturedAt = new Date(Date.now() - 3_500_000).toISOString();
    db.prepare(
      `INSERT INTO reviewed_prs (
         repo, pr_number, reviewed_at, reviewer, pr_state, review_status,
         review_attempts, reviewer_session_uuid, reviewer_started_at,
         reviewer_head_sha, reviewer_lease_expires_at, infra_auto_recover_attempts
       ) VALUES (?, ?, ?, ?, 'open', 'reviewing', 7, ?, ?, ?, ?, 2)`
    ).run(
      'laceyenterprises/agent-os',
      134,
      staleStartedAt,
      'gemini',
      'active-session',
      activeStartedAt,
      'new-head',
      new Date(Date.now() + 60_000).toISOString()
    );
    db.prepare(
      `INSERT INTO reviewer_passes (
         repo, pr_number, attempt_number, reviewer_class, reviewer_model,
         pass_kind, started_at, status, head_sha, gh_comment_id,
         body_captured_at, verdict, metadata_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?)`
    ).run(
      'laceyenterprises/agent-os',
      134,
      1,
      'gemini',
      'gemini',
      'rereview',
      staleStartedAt,
      'old-head',
      '5149385186',
      bodyCapturedAt,
      'comment-only',
      JSON.stringify({ reviewerSessionUuid: 'stale-session' })
    );

    const result = reapRunningPassTimeouts({ db, rootDir, log: { log() {}, warn() {}, error() {} } });
    assert.equal(result.reaped, 1);
    assert.equal(result.postedReviewArtifactsRecovered, 1);

    const pass = db.prepare(`SELECT status, ended_at FROM reviewer_passes WHERE pr_number = 134`).get();
    assert.equal(pass.status, 'completed');
    assert.equal(pass.ended_at, bodyCapturedAt);

    const review = db.prepare(
      `SELECT review_status, posted_at, review_attempts, reviewer_session_uuid,
              reviewer_started_at, reviewer_head_sha, infra_auto_recover_attempts
         FROM reviewed_prs
        WHERE pr_number = 134`
    ).get();
    assert.equal(review.review_status, 'reviewing');
    assert.equal(review.posted_at, null);
    assert.equal(review.review_attempts, 7);
    assert.equal(review.reviewer_session_uuid, 'active-session');
    assert.equal(review.reviewer_started_at, activeStartedAt);
    assert.equal(review.reviewer_head_sha, 'new-head');
    assert.equal(review.infra_auto_recover_attempts, 2);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('reapRunningPassTimeouts releases matching reviewed_prs claim for retry', () => {
  const { rootDir, db } = setupDb();
  try {
    const startedAt = new Date(Date.now() - 3_605_000).toISOString();
    db.prepare(
      `INSERT INTO reviewed_prs (
         repo, pr_number, reviewed_at, reviewer, pr_state, review_status,
         reviewer_session_uuid,
         reviewer_started_at, reviewer_head_sha, reviewer_lease_expires_at,
         infra_auto_recover_attempts
       ) VALUES (?, ?, ?, ?, 'open', 'reviewing', ?, ?, ?, ?, 0)`
    ).run(
      'laceyenterprises/agent-os',
      129,
      startedAt,
      'codex',
      'session-129',
      new Date(Date.now() - 3_604_000).toISOString(),
      'abc123',
      new Date(Date.now() - 1_000).toISOString()
    );
    db.prepare(
      `INSERT INTO reviewer_passes (
         repo, pr_number, attempt_number, reviewer_class, pass_kind,
         started_at, status, head_sha, metadata_json
       ) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?)`
    ).run(
      'laceyenterprises/agent-os',
      129,
      1,
      'codex',
      'first-pass',
      startedAt,
      'abc123',
      JSON.stringify({ reviewerSessionUuid: 'session-129' })
    );

    const result = reapRunningPassTimeouts({ db, rootDir, log: { log() {}, warn() {}, error() {} } });
    assert.equal(result.reaped, 1);
    assert.equal(result.reviewClaimsReleased, 1);
    assert.equal(result.reviewClaimsFailed, 0);

    const pass = db.prepare(
      `SELECT status, metadata_json, ended_at FROM reviewer_passes WHERE pr_number = 129`
    ).get();
    assert.equal(pass.status, 'failed');
    assert.ok(pass.ended_at);
    assert.equal(JSON.parse(pass.metadata_json).failureClass, 'reviewer-timeout');

    const review = db.prepare(
      `SELECT review_status, failed_at, failure_message, reviewer_lease_expires_at,
              infra_auto_recover_attempts
         FROM reviewed_prs
        WHERE pr_number = 129`
    ).get();
    assert.equal(review.review_status, 'pending-upstream');
    assert.ok(review.failed_at);
    assert.match(review.failure_message, /^\[reviewer-timeout\]/);
    assert.equal(review.reviewer_lease_expires_at, null);
    assert.equal(review.infra_auto_recover_attempts, 1);

    const cascadeState = readCascadeState(rootDir, {
      repo: 'laceyenterprises/agent-os',
      prNumber: 129,
    });
    assert.deepEqual(cascadeState.transientFailureBreakdownByModel, {
      codex: { 'reviewer-timeout': 1 },
    });
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('reapRunningPassTimeouts fails cap-exhausted claim when pass lacks session metadata', () => {
  const { rootDir, db } = setupDb();
  try {
    const claimStartedAt = new Date(Date.now() - 3_607_000).toISOString();
    const passStartedAt = new Date(Date.now() - 3_605_000).toISOString();
    db.prepare(
      `INSERT INTO reviewed_prs (
         repo, pr_number, reviewed_at, reviewer, pr_state, review_status,
         reviewer_session_uuid,
         reviewer_started_at, reviewer_head_sha, reviewer_lease_expires_at,
         infra_auto_recover_attempts
       ) VALUES (?, ?, ?, ?, 'open', 'reviewing', ?, ?, ?, ?, ?)`
    ).run(
      'laceyenterprises/agent-os',
      131,
      claimStartedAt,
      'codex',
      'session-131',
      claimStartedAt,
      'abc123',
      new Date(Date.now() - 1_000).toISOString(),
      DEFAULT_REVIEWER_LEASE_RECOVERY_MAX_ATTEMPTS
    );
    db.prepare(
      `INSERT INTO reviewer_passes (
         repo, pr_number, attempt_number, reviewer_class, pass_kind,
         started_at, status, head_sha, metadata_json
       ) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?)`
    ).run(
      'laceyenterprises/agent-os',
      131,
      1,
      'codex',
      'first-pass',
      passStartedAt,
      'abc123',
      JSON.stringify({})
    );

    const result = reapRunningPassTimeouts({ db, rootDir, log: { log() {}, warn() {}, error() {} } });
    assert.equal(result.reaped, 1);
    assert.equal(result.reviewClaimsReleased, 0);
    assert.equal(result.reviewClaimsFailed, 1);

    const pass = db.prepare(
      `SELECT status, metadata_json, ended_at FROM reviewer_passes WHERE pr_number = 131`
    ).get();
    assert.equal(pass.status, 'failed');
    assert.ok(pass.ended_at);
    assert.equal(JSON.parse(pass.metadata_json).failureClass, 'reviewer-timeout');

    const review = db.prepare(
      `SELECT review_status, failed_at, failure_message, reviewer_lease_expires_at,
              infra_auto_recover_attempts
         FROM reviewed_prs
        WHERE pr_number = 131`
    ).get();
    assert.equal(review.review_status, 'failed');
    assert.ok(review.failed_at);
    assert.match(review.failure_message, /infra auto-recovery cap exhausted/);
    assert.equal(review.reviewer_lease_expires_at, null);
    assert.equal(review.infra_auto_recover_attempts, DEFAULT_REVIEWER_LEASE_RECOVERY_MAX_ATTEMPTS);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('reapRunningPassTimeouts does not fall back when pass session metadata conflicts', () => {
  const { rootDir, db } = setupDb();
  try {
    const startedAt = new Date(Date.now() - 3_605_000).toISOString();
    db.prepare(
      `INSERT INTO reviewed_prs (
         repo, pr_number, reviewed_at, reviewer, pr_state, review_status,
         reviewer_session_uuid, reviewer_started_at, reviewer_head_sha,
         infra_auto_recover_attempts
       ) VALUES (?, ?, ?, ?, 'open', 'reviewing', ?, ?, ?, 0)`
    ).run(
      'laceyenterprises/agent-os',
      132,
      startedAt,
      'codex',
      'active-session',
      startedAt,
      'abc123'
    );
    db.prepare(
      `INSERT INTO reviewer_passes (
         repo, pr_number, attempt_number, reviewer_class, pass_kind,
         started_at, status, head_sha, metadata_json
       ) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?)`
    ).run(
      'laceyenterprises/agent-os',
      132,
      1,
      'codex',
      'first-pass',
      startedAt,
      'abc123',
      JSON.stringify({ reviewerSessionUuid: 'stale-session' })
    );

    const result = reapRunningPassTimeouts({ db, rootDir, log: { log() {}, warn() {}, error() {} } });
    assert.equal(result.reaped, 0);
    assert.equal(result.reviewClaimsReleased, 0);
    assert.equal(result.reviewClaimsFailed, 0);

    const pass = db.prepare(`SELECT status, ended_at FROM reviewer_passes WHERE pr_number = 132`).get();
    assert.equal(pass.status, 'running');
    assert.equal(pass.ended_at, null);
    const review = db.prepare(`SELECT review_status FROM reviewed_prs WHERE pr_number = 132`).get();
    assert.equal(review.review_status, 'reviewing');
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('reapRunningPassTimeouts leaves pass running when active claim evidence differs', () => {
  const { rootDir, db } = setupDb();
  try {
    const passStartedAt = new Date(Date.now() - 3_605_000).toISOString();
    const activeStartedAt = new Date(Date.now() - 60_000).toISOString();
    db.prepare(
      `INSERT INTO reviewed_prs (
         repo, pr_number, reviewed_at, reviewer, pr_state, review_status,
         reviewer_session_uuid, reviewer_started_at, reviewer_head_sha,
         infra_auto_recover_attempts
       ) VALUES (?, ?, ?, ?, 'open', 'reviewing', ?, ?, ?, 0)`
    ).run(
      'laceyenterprises/agent-os',
      130,
      passStartedAt,
      'codex',
      'active-session',
      activeStartedAt,
      'new-head'
    );
    db.prepare(
      `INSERT INTO reviewer_passes (
         repo, pr_number, attempt_number, reviewer_class, pass_kind,
         started_at, status, head_sha, metadata_json
       ) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?)`
    ).run(
      'laceyenterprises/agent-os',
      130,
      1,
      'codex',
      'first-pass',
      passStartedAt,
      'old-head',
      JSON.stringify({ reviewerSessionUuid: 'old-session' })
    );

    const result = reapRunningPassTimeouts({ db, rootDir, log: { log() {}, warn() {}, error() {} } });
    assert.equal(result.reaped, 0);
    assert.equal(result.reviewClaimsReleased, 0);

    const pass = db.prepare(`SELECT status, ended_at FROM reviewer_passes WHERE pr_number = 130`).get();
    assert.equal(pass.status, 'running');
    assert.equal(pass.ended_at, null);
    const review = db.prepare(`SELECT review_status FROM reviewed_prs WHERE pr_number = 130`).get();
    assert.equal(review.review_status, 'reviewing');
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('reapRunningPassTimeouts does not overwrite a settled pass', () => {
  const { rootDir, db } = setupDb();
  try {
    db.prepare(
      `INSERT INTO reviewer_passes (
         repo, pr_number, attempt_number, reviewer_class, pass_kind, started_at, ended_at, status, metadata_json
       ) VALUES (?, ?, ?, ?, ?, datetime('now', '-7200 seconds'), datetime('now', '-60 seconds'), 'completed', ?)`
    ).run('laceyenterprises/agent-os', 127, 1, 'codex', 'first-pass', JSON.stringify({ verdict: 'comment-only' }));

    const result = reapRunningPassTimeouts({ db, rootDir });
    assert.equal(result.reaped, 0);

    const row = db.prepare(
      `SELECT status, metadata_json, ended_at FROM reviewer_passes WHERE pr_number = 127`
    ).get();
    assert.equal(row.status, 'completed');
    assert.ok(row.ended_at);
    assert.deepEqual(JSON.parse(row.metadata_json), { verdict: 'comment-only' });
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('reapRunningPassTimeouts skips running passes with unparsable started_at', () => {
  const { rootDir, db } = setupDb();
  try {
    db.prepare(
      `INSERT INTO reviewer_passes (
         repo, pr_number, attempt_number, reviewer_class, pass_kind, started_at, status
       ) VALUES (?, ?, ?, ?, ?, ?, 'running')`
    ).run('laceyenterprises/agent-os', 128, 1, 'codex', 'first-pass', 'not-a-timestamp');

    const result = reapRunningPassTimeouts({ db, rootDir });
    assert.equal(result.reaped, 0);

    const row = db.prepare(`SELECT status, ended_at FROM reviewer_passes WHERE pr_number = 128`).get();
    assert.equal(row.status, 'running');
    assert.equal(row.ended_at, null);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('reapRunningPassTimeouts leaves fresh running pass untouched', () => {
  const { rootDir, db } = setupDb();
  try {
    db.prepare(
      `INSERT INTO reviewer_passes (
         repo, pr_number, attempt_number, reviewer_class, pass_kind, started_at, status
       ) VALUES (?, ?, ?, ?, ?, datetime('now', '-3500 seconds'), 'running')`
    ).run('laceyenterprises/agent-os', 124, 1, 'codex', 'first-pass');

    const result = reapRunningPassTimeouts({ db, rootDir });
    assert.equal(result.reaped, 0);

    const row = db.prepare(`SELECT status FROM reviewer_passes WHERE pr_number = 124`).get();
    assert.equal(row.status, 'running');
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('reapRunningPassTimeouts honors custom threshold via env', () => {
  const { rootDir, db } = setupDb();
  const oldEnv = process.env.AGENT_OS_REVIEWER_RUNNING_PASS_TIMEOUT_SECONDS;
  try {
    process.env.AGENT_OS_REVIEWER_RUNNING_PASS_TIMEOUT_SECONDS = '7200';
    db.prepare(
      `INSERT INTO reviewer_passes (
         repo, pr_number, attempt_number, reviewer_class, pass_kind, started_at, status
       ) VALUES (?, ?, ?, ?, ?, datetime('now', '-3700 seconds'), 'running')`
    ).run('laceyenterprises/agent-os', 125, 1, 'codex', 'first-pass');

    const result = reapRunningPassTimeouts({ db, rootDir });
    assert.equal(result.reaped, 0); // 3700s < 7200s, so untouched

    db.prepare(
      `INSERT INTO reviewer_passes (
         repo, pr_number, attempt_number, reviewer_class, pass_kind, started_at, status
       ) VALUES (?, ?, ?, ?, ?, datetime('now', '-7300 seconds'), 'running')`
    ).run('laceyenterprises/agent-os', 126, 1, 'codex', 'first-pass');

    const result2 = reapRunningPassTimeouts({ db, rootDir });
    assert.equal(result2.reaped, 1); // 7300s > 7200s, reaped

    const row = db.prepare(`SELECT status FROM reviewer_passes WHERE pr_number = 126`).get();
    assert.equal(row.status, 'failed');
  } finally {
    if (oldEnv === undefined) {
      delete process.env.AGENT_OS_REVIEWER_RUNNING_PASS_TIMEOUT_SECONDS;
    } else {
      process.env.AGENT_OS_REVIEWER_RUNNING_PASS_TIMEOUT_SECONDS = oldEnv;
    }
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});


test('GEMTIMEOUT-01: one-chunk leases use one scaled call plus process slack', () => {
  const callMs = resolveAgyReviewerSubprocessTimeoutMs({});
  assert.equal(resolveGeminiReviewerProcessTimeoutMs({}), callMs + REVIEWER_PROCESS_SLACK_MS);
  assert.ok(resolveGeminiReviewerProcessTimeoutMs({}) < AGY_CHUNK_TIMEOUT_CAP_MS);
  const single = resolveAgyChunkTimeoutPlan({ chunkCount: 1, env: {} });
  const multi = resolveAgyChunkTimeoutPlan({ chunkCount: 4, env: {} });
  assert.ok(resolveGeminiReviewerProcessTimeoutMs({}, { plan: multi }) > resolveGeminiReviewerProcessTimeoutMs({}, { plan: single }));
  assert.equal(resolveGeminiReviewerProcessTimeoutMs({}, { plan: multi }), multi.timeoutMs + REVIEWER_PROCESS_SLACK_MS);
});

test('GEMTIMEOUT-01: maximum load scales each call once, never the refusal cap', async t => {
  const os = await import('node:os');
  t.mock.method(os.default, 'loadavg', () => [os.default.cpus().length * 100, 0, 0]);
  // Unavailable CPU evidence grants the full configured load multiplier.
  const cp = await import('node:child_process');
  t.mock.method(cp.default, 'execFileSync', () => { throw new Error('synthetic unavailable sample'); });
  const { syncBuiltinESMExports } = await import('node:module');
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  assert.equal(resolveAgyChunkTimeoutCapMs({}), AGY_CHUNK_TIMEOUT_CAP_MS);
  assert.equal(resolveGeminiReviewerProcessTimeoutMs({}), DEFAULT_REVIEWER_TIMEOUT_MS * 6 + REVIEWER_PROCESS_SLACK_MS);
  const plan = resolveAgyChunkTimeoutPlan({ chunkCount: 2, env: {} });
  const leaseMs = resolveGeminiReviewerProcessTimeoutMs({}, { plan });
  assert.equal(leaseMs, plan.timeoutMs + REVIEWER_PROCESS_SLACK_MS);
  assert.ok(leaseMs <= AGY_CHUNK_TIMEOUT_CAP_MS && leaseMs <= MAX_TIMER_DELAY_MS);
  assert.equal(resolveGeminiReviewerProcessTimeoutMs({}, { plan: { timeoutMs: AGY_CHUNK_TIMEOUT_CAP_MS } }), AGY_CHUNK_TIMEOUT_CAP_MS);
  const saturated = resolveAgyChunkTimeoutPlan({ chunkCount: 3, env: {} });
  assert.ok(saturated.perChunkTimeoutMs < saturated.requestedPerChunkTimeoutMs);
  assert.equal(resolveGeminiReviewerProcessTimeoutMs({}, { plan: saturated }), AGY_CHUNK_TIMEOUT_CAP_MS);
});

test('REVTOKENFLOOR-01: the nominal reviewer timeout ignores host load; the resolved timeout stays load-aware', async t => {
  const { underMaxLoad } = await import('./helpers/load-time-kit.mjs');
  const multiplier = underMaxLoad(t);
  const env = { ADVERSARIAL_REVIEWER_TIMEOUT_MS: String(30 * 60 * 1000) };
  assert.equal(resolveNominalReviewerTimeoutMs(env), 30 * 60 * 1000);
  assert.equal(resolveNominalReviewerTimeoutMs({ ADVERSARIAL_REVIEWER_TIMEOUT_MS: '0' }), DEFAULT_REVIEWER_TIMEOUT_MS);
  assert.equal(resolveReviewerTimeoutMs(env), 30 * 60 * 1000 * multiplier);
});
