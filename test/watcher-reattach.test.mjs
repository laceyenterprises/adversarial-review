import './helpers/load-aware-timeout-fixture.mjs';
import './helpers/rate-limit-state-isolation.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { Octokit } from '@octokit/rest';
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { writeReviewerRunRecord } from '../src/adapters/reviewer-runtime/run-state.mjs';
import { createWatcherOctokit } from '../src/conditional-request.mjs';
import { createGithubOwnerTokenSelector } from '../src/github-owner-token.mjs';
import {
  _resetReviewerTokenRefreshClockForTest,
  fetchReviewerTokenFromBroker,
  refreshWatcherGithubToken,
} from '../src/reviewer-broker-refresh.mjs';
import { reconcileOrphanedReviewing, shouldReconcileReviewerSession } from '../src/reviewer-orphan-reconcile.mjs';
import { ensureReviewStateSchema } from '../src/review-state.mjs';
import { fixtureAdapterBin, tokenFixture } from './helpers/github-adapter-token-fixture.mjs';
import {
  LEGACY_ORPHAN_FAILURE_MESSAGE,
  NULL_PGID_FAILURE_MESSAGE,
  POSTED_REVIEW_CLEANUP_RECHECK_DELAYS_MS,
  findReviewerProcessBySessionUuid,
  makeReviewPostedProbe,
  reconcileReviewerSessions as reconcile,
} from '../src/reviewer-reattach.mjs';

const REPO = 'laceyenterprises/adversarial-review';
const PR = 70;
const STARTED_AT = '2026-05-11T05:10:00.000Z';
const FAILURE_AT = '2026-05-11T05:20:00.000Z';
const HEAD_SHA = 'abc123';

const roots = new Map();
test.after(() => {
  for (const root of roots.values()) rmSync(root, { recursive: true, force: true });
});

function reconcileReviewerSessions(options) {
  return reconcile({ rootDir: roots.get(options.db), ...options });
}

function setupDb() {
  const db = new Database(':memory:');
  ensureReviewStateSchema(db);
  roots.set(db, mkdtempSync(join(tmpdir(), 'reviewer-reattach-fixture-')));
  return db;
}

function seedReviewing(db, overrides = {}) {
  const sessionUuid = Object.hasOwn(overrides, 'sessionUuid') ? overrides.sessionUuid : 'session-70';
  db.prepare(
    `INSERT INTO reviewed_prs
       (repo, pr_number, reviewed_at, reviewer, pr_state, review_status,
        review_attempts, last_attempted_at, reviewer_session_uuid,
        reviewer_pgid, reviewer_started_at, reviewer_head_sha, reviewer_timeout_ms,
        reviewer_lease_expires_at, infra_auto_recover_attempts)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    overrides.repo || REPO,
    overrides.prNumber || PR,
    '2026-05-11T05:09:00.000Z',
    overrides.reviewer || 'codex',
    overrides.prState || 'open',
    'reviewing',
    overrides.reviewAttempts ?? 2,
    Object.prototype.hasOwnProperty.call(overrides, 'lastAttemptedAt')
      ? overrides.lastAttemptedAt
      : STARTED_AT,
    sessionUuid,
    Object.prototype.hasOwnProperty.call(overrides, 'pgid') ? overrides.pgid : 9001,
    Object.prototype.hasOwnProperty.call(overrides, 'startedAt')
      ? overrides.startedAt
      : STARTED_AT,
    Object.prototype.hasOwnProperty.call(overrides, 'headSha') ? overrides.headSha : HEAD_SHA,
    Object.prototype.hasOwnProperty.call(overrides, 'reviewerTimeoutMs')
      ? overrides.reviewerTimeoutMs
      : null,
    Object.prototype.hasOwnProperty.call(overrides, 'reviewerLeaseExpiresAt')
      ? overrides.reviewerLeaseExpiresAt
      : null,
    overrides.infraAutoRecoverAttempts ?? 0
  );

  if (sessionUuid) {
    writeReviewerRunRecord(roots.get(db), {
      sessionUuid,
      state: overrides.runState || 'completed',
      spawnedAt: overrides.startedAt || overrides.lastAttemptedAt || STARTED_AT,
      subjectContext: { builderTag: overrides.builderClass || 'grok' },
    });
  }

  if (
    Object.prototype.hasOwnProperty.call(overrides, 'mergedAt') ||
    Object.prototype.hasOwnProperty.call(overrides, 'closedAt')
  ) {
    db.prepare(
      `UPDATE reviewed_prs
          SET merged_at = ?,
              closed_at = ?
        WHERE repo = ?
          AND pr_number = ?`
    ).run(
      Object.prototype.hasOwnProperty.call(overrides, 'mergedAt') ? overrides.mergedAt : null,
      Object.prototype.hasOwnProperty.call(overrides, 'closedAt') ? overrides.closedAt : null,
      overrides.repo || REPO,
      overrides.prNumber || PR
    );
  }

  if (
    Object.prototype.hasOwnProperty.call(overrides, 'reviewPopulationRetryAttempts') ||
    Object.prototype.hasOwnProperty.call(overrides, 'reviewPopulationRetryLastAt') ||
    Object.prototype.hasOwnProperty.call(overrides, 'reviewPopulationRetryHeadSha') ||
    Object.prototype.hasOwnProperty.call(overrides, 'quotaResetAtUtc')
  ) {
    db.prepare(
      `UPDATE reviewed_prs
          SET review_population_retry_attempts = ?,
              review_population_retry_last_at = ?,
              review_population_retry_head_sha = ?,
              quota_reset_at_utc = ?
        WHERE repo = ?
          AND pr_number = ?`
    ).run(
      overrides.reviewPopulationRetryAttempts ?? 0,
      Object.prototype.hasOwnProperty.call(overrides, 'reviewPopulationRetryLastAt')
        ? overrides.reviewPopulationRetryLastAt
        : null,
      Object.prototype.hasOwnProperty.call(overrides, 'reviewPopulationRetryHeadSha')
        ? overrides.reviewPopulationRetryHeadSha
        : null,
      Object.prototype.hasOwnProperty.call(overrides, 'quotaResetAtUtc')
        ? overrides.quotaResetAtUtc
        : null,
      overrides.repo || REPO,
      overrides.prNumber || PR
    );
  }
}

function seedReviewerPassArtifact(db, overrides = {}) {
  db.prepare(
    `INSERT INTO reviewer_passes
       (repo, pr_number, attempt_number, reviewer_class, reviewer_model, pass_kind,
        started_at, ended_at, status, head_sha, verdict, body_md, gh_comment_id,
        body_captured_at, metadata_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    overrides.repo || REPO,
    overrides.prNumber || PR,
    overrides.attemptNumber ?? 3,
    overrides.reviewerClass || 'codex',
    overrides.reviewerModel || 'codex',
    overrides.passKind || 'first-pass',
    overrides.startedAt || STARTED_AT,
    overrides.endedAt || '2026-05-11T05:13:10.000Z',
    overrides.status || 'completed',
    Object.prototype.hasOwnProperty.call(overrides, 'headSha') ? overrides.headSha : HEAD_SHA,
    overrides.verdict || 'comment-only',
    overrides.bodyMd || '## Verdict\n\nComment only',
    overrides.ghCommentId || 'IC_posted',
    overrides.bodyCapturedAt || '2026-05-11T05:13:10.000Z',
    overrides.metadataJson || '{}'
  );
}

function readRow(db, repo = REPO, prNumber = PR) {
  return db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?').get(repo, prNumber);
}

function makeOctokit(reviews = []) {
  const calls = [];
  return {
    calls,
    rest: {
      pulls: {
        listReviews: async (params) => {
          calls.push(params);
          return { data: typeof reviews === 'function' ? reviews(calls.length, params) : reviews };
        },
      },
    },
  };
}

function makeLog() {
  const lines = [];
  return {
    lines,
    log(message) { lines.push(String(message)); },
    warn(message) { lines.push(String(message)); },
  };
}

function noReviewerProcessFound() {
  return { found: false };
}

test('reattaches when pgid is alive, head sha is unchanged, and no review is posted', async () => {
  const db = setupDb();
  seedReviewing(db);
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    probeSession: () => ({ alive: true, matched: true }),
    fetchHeadSha: async () => HEAD_SHA,
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'reviewing');
  assert.equal(row.review_attempts, 2, 'reattach must not burn an attempt');
  assert.match(log.lines.join('\n'), /reviewer_reattach_alive/);
  assert.match(log.lines.join('\n'), /session=session-70 pgid=9001/);
});

test('merged reviewing rows are skipped and their live reviewer process is cancelled', async () => {
  const db = setupDb();
  seedReviewing(db, {
    prState: 'merged',
    mergedAt: '2026-05-11T05:19:00.000Z',
  });
  const killed = [];
  const settled = [];
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    probeSession: () => ({ alive: true, matched: true }),
    killProcessGroup: (pgid, signal) => killed.push({ pgid, signal }),
    fetchHeadSha: async () => {
      throw new Error('merged rows must not probe GitHub heads');
    },
    findPostedReview: async () => {
      throw new Error('merged rows must not probe GitHub reviews');
    },
    onTerminalDeadSession: async (event) => settled.push(event),
  });

  const row = readRow(db);
  assert.equal(row.pr_state, 'merged');
  assert.equal(row.review_status, 'skipped');
  assert.equal(row.reviewer_session_uuid, null);
  assert.equal(row.reviewer_pgid, null);
  assert.equal(row.reviewer_started_at, null);
  assert.equal(row.reviewer_head_sha, null);
  assert.equal(row.reviewer_timeout_ms, null);
  assert.equal(row.reviewer_lease_expires_at, null);
  assert.deepEqual(killed, [{ pgid: 9001, signal: 'SIGKILL' }]);
  assert.deepEqual(
    settled.map(({ state, reason }) => ({ state, reason })),
    [{ state: 'cancelled', reason: 'merged-pr-reviewer-claim-cleared' }]
  );
  assert.match(log.lines.join('\n'), /reviewer_reattach_terminal_claim_cleared state=merged/);
});

test('closed reviewing rows cancel a verified live reviewer and clear its claim', async () => {
  const db = setupDb();
  seedReviewing(db, { prState: 'closed', closedAt: '2026-05-11T05:19:00.000Z' });
  const killed = [];
  const settled = [];
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    fetchLivePrState: async () => 'closed',
    probeSession: () => ({ alive: true, matched: true }),
    killProcessGroup: (pgid, signal) => { killed.push({ pgid, signal }); return true; },
    fetchHeadSha: async () => { throw new Error('closed rows must not probe GitHub heads'); },
    findPostedReview: async () => { throw new Error('closed rows must not probe GitHub reviews'); },
    onTerminalDeadSession: async (event) => settled.push(event),
  });

  const row = readRow(db);
  assert.equal(row.pr_state, 'closed');
  assert.equal(row.closed_at, '2026-05-11T05:19:00.000Z');
  assert.equal(row.review_status, 'skipped');
  assert.equal(row.reviewer_session_uuid, null);
  assert.equal(row.reviewer_pgid, null);
  assert.deepEqual(killed, [{ pgid: 9001, signal: 'SIGKILL' }]);
  assert.deepEqual(
    settled.map(({ state, reason }) => ({ state, reason })),
    [{ state: 'cancelled', reason: 'closed-pr-reviewer-claim-cleared' }]
  );
  assert.match(log.lines.join('\n'), /reviewer_reattach_terminal_claim_cleared state=closed/);
});

test('live merged PR takes precedence over a stale closed row before cancelling its reviewer', async () => {
  const db = setupDb();
  seedReviewing(db, { prState: 'closed', closedAt: '2026-05-11T05:19:00.000Z' });
  const mergedAt = '2026-05-11T05:19:30.000Z';
  const killed = [];
  const settled = [];
  const octokit = makeOctokit([]);
  octokit.rest.pulls.get = async () => ({ data: {
    state: 'closed', merged: true, merged_at: mergedAt,
  } });

  await reconcileReviewerSessions({
    db,
    octokit,
    now: new Date(FAILURE_AT),
    log: makeLog(),
    probeSession: () => ({ alive: true, matched: true }),
    killProcessGroup: (pgid, signal) => { killed.push({ pgid, signal }); return true; },
    fetchHeadSha: async () => { throw new Error('merged rows must not probe GitHub heads'); },
    findPostedReview: async () => { throw new Error('merged rows must not probe GitHub reviews'); },
    onTerminalDeadSession: async (event) => settled.push(event),
  });

  const row = readRow(db);
  assert.equal(row.pr_state, 'merged');
  assert.equal(row.merged_at, mergedAt);
  assert.equal(row.closed_at, null);
  assert.equal(row.review_status, 'skipped');
  assert.deepEqual(killed, [{ pgid: 9001, signal: 'SIGKILL' }]);
  assert.deepEqual(settled.map(({ state, settledAt, reason }) => ({ state, settledAt, reason })), [
    { state: 'cancelled', settledAt: mergedAt, reason: 'merged-pr-reviewer-claim-cleared' },
  ]);
});

test('stale closed row is restored when GitHub says the PR reopened', async () => {
  const db = setupDb();
  seedReviewing(db, { prState: 'closed', closedAt: '2026-05-11T05:19:00.000Z' });
  const killed = [];
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    fetchLivePrState: async () => 'open',
    fetchHeadSha: async () => HEAD_SHA,
    findPostedReview: async () => null,
    probeSession: () => ({ alive: true, matched: true }),
    killProcessGroup: (pgid, signal) => { killed.push({ pgid, signal }); return true; },
  });

  const row = readRow(db);
  assert.equal(row.pr_state, 'open');
  assert.equal(row.closed_at, null);
  assert.equal(row.review_status, 'reviewing');
  assert.equal(row.reviewer_session_uuid, 'session-70');
  assert.deepEqual(killed, []);
  assert.match(log.lines.join('\n'), /reviewer_reattach_reopened_pr_restored/);
});

test('reopened PR with a new head kills the stale reviewer and requeues review', async () => {
  const db = setupDb();
  seedReviewing(db, { prState: 'closed', closedAt: '2026-05-11T05:19:00.000Z' });
  const killed = [];
  const settled = [];

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log: makeLog(),
    fetchLivePrState: async () => 'open',
    fetchHeadSha: async () => 'new-head-sha',
    probeSession: () => ({ alive: true, matched: true }),
    killProcessGroup: (pgid, signal) => { killed.push({ pgid, signal }); return true; },
    findPostedReview: async () => { throw new Error('stale head must not probe reviews'); },
    onTerminalDeadSession: async (event) => settled.push(event),
  });

  const row = readRow(db);
  assert.equal(row.pr_state, 'open');
  assert.equal(row.closed_at, null);
  assert.equal(row.review_status, 'pending');
  assert.equal(row.reviewer_session_uuid, null);
  assert.equal(row.reviewer_head_sha, null);
  assert.deepEqual(killed, [{ pgid: 9001, signal: 'SIGKILL' }]);
  assert.deepEqual(settled.map(({ state, reason }) => ({ state, reason })), [
    { state: 'cancelled', reason: 'stale-head-superseded' },
  ]);
});

test('closed reviewer remains live when GitHub state cannot be verified', async () => {
  const db = setupDb();
  seedReviewing(db, { prState: 'closed', closedAt: '2026-05-11T05:19:00.000Z' });
  const killed = [];

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log: makeLog(),
    fetchLivePrState: async () => { throw new Error('GitHub unavailable'); },
    probeSession: () => ({ alive: true, matched: true }),
    killProcessGroup: (pgid, signal) => { killed.push({ pgid, signal }); return true; },
  });

  assert.equal(readRow(db).pr_state, 'closed');
  assert.equal(readRow(db).review_status, 'reviewing');
  assert.deepEqual(killed, []);
});

for (const [label, overrides, now, expired, env] of [
  ['persisted two-hour lease without timeout', { reviewerLeaseExpiresAt: '2026-05-11T07:10:00.000Z' }, '2026-05-11T06:10:00.000Z', false],
  ['persisted lease with shorter recorded timeout', { reviewerLeaseExpiresAt: '2026-05-11T07:10:00.000Z', reviewerTimeoutMs: 20 * 60_000 }, '2026-05-11T06:10:00.000Z', false],
  ['persisted lease at expiry', { reviewerLeaseExpiresAt: '2026-05-11T07:10:00.000Z' }, '2026-05-11T07:10:00.000Z', true],
  ['oversized lease before ceiling', { reviewerLeaseExpiresAt: '2026-05-11T19:10:00.000Z' }, '2026-05-11T08:09:59.000Z', false],
  ['oversized lease at ceiling', { reviewerLeaseExpiresAt: '2026-05-11T19:10:00.000Z' }, '2026-05-11T08:10:00.000Z', true],
  ['missing lease uses fallback', {}, '2026-05-11T05:30:00.000Z', true],
  ['scoped shorter ceiling', { reviewerLeaseExpiresAt: '2026-05-11T07:10:00.000Z' }, '2026-05-11T06:10:00.000Z', true, { AGENT_OS_REVIEWER_CEILING_MAX_SECONDS: '3600' }],
  ['scoped longer ceiling', { reviewerLeaseExpiresAt: '2026-05-11T09:10:00.000Z' }, '2026-05-11T08:10:00.000Z', false, { AGENT_OS_REVIEWER_CEILING_MAX_SECONDS: '14400' }],
]) {
  test(`unverified closed reviewer respects ${label}`, async () => {
    const db = setupDb();
    seedReviewing(db, { prState: 'closed', closedAt: FAILURE_AT, ...overrides });
    const killed = [];
    await reconcileReviewerSessions({
      db,
      octokit: makeOctokit([]),
      now: new Date(now),
      env,
      log: makeLog(),
      reviewerDeadlineMs: 20 * 60_000,
      fetchLivePrState: async () => { throw new Error('GitHub unavailable'); },
      probeSession: () => ({ alive: true, matched: true }),
      killProcessGroup: (pgid, signal) => { killed.push({ pgid, signal }); return true; },
    });
    assert.equal(readRow(db).review_status, expired ? 'failed-orphan' : 'reviewing');
    assert.deepEqual(killed, expired ? [{ pgid: 9001, signal: 'SIGKILL' }] : []);
  });
}

for (const [label, fetchLivePrState] of [
  ['GitHub state fetch fails', async () => { throw new Error('GitHub unavailable'); }],
  ['GitHub state is unknown', async () => ({ state: 'UNKNOWN' })],
]) {
  test(`expired closed reviewer releases its slot when ${label}`, async () => {
    const db = setupDb();
    seedReviewing(db, {
      prState: 'closed',
      closedAt: '2026-05-11T05:19:00.000Z',
      reviewerLeaseExpiresAt: '2026-05-11T05:19:30.000Z',
    });
    const killed = [];
    const settled = [];

    await reconcileReviewerSessions({
      db,
      octokit: makeOctokit([]),
      now: new Date(FAILURE_AT),
      log: makeLog(),
      fetchLivePrState,
      fetchHeadSha: async () => { throw new Error('unverified terminal row must not probe GitHub heads'); },
      findPostedReview: async () => { throw new Error('unverified terminal row must not probe GitHub reviews'); },
      probeSession: () => ({ alive: true, matched: true }),
      killProcessGroup: (pgid, signal) => { killed.push({ pgid, signal }); return true; },
      onTerminalDeadSession: async (event) => settled.push(event),
    });

    const row = readRow(db);
    assert.equal(row.pr_state, 'closed');
    assert.equal(row.review_status, 'failed-orphan');
    assert.deepEqual(killed, [{ pgid: 9001, signal: 'SIGKILL' }]);
    assert.deepEqual(settled.map(({ state, reason }) => ({ state, reason })), [
      { state: 'failed', reason: 'closed-pr-state-unverified-lease-expired' },
    ]);
  });
}

test('unverified expired closed reviewer never kills an unmatched process group', async () => {
  const db = setupDb();
  seedReviewing(db, {
    prState: 'closed',
    closedAt: '2026-05-11T05:19:00.000Z',
    reviewerLeaseExpiresAt: '2026-05-11T05:19:30.000Z',
  });
  const killed = [];

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log: makeLog(),
    fetchLivePrState: async () => { throw new Error('GitHub unavailable'); },
    probeSession: () => ({ alive: true, matched: false }),
    killProcessGroup: (pgid, signal) => { killed.push({ pgid, signal }); return true; },
  });

  assert.equal(readRow(db).review_status, 'failed-orphan');
  assert.deepEqual(killed, []);
});

test('terminal reviewer claims take priority under the per-poll reconcile cap', async () => {
  const db = setupDb();
  seedReviewing(db, { prNumber: 69 });
  seedReviewing(db, { prNumber: 70, prState: 'closed', closedAt: '2026-05-11T05:19:00.000Z' });
  const killed = [];

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    maxRows: 1,
    shouldReconcileRow: () => true,
    fetchLivePrState: async () => 'closed',
    probeSession: () => ({ alive: true, matched: true }),
    killProcessGroup: (pgid, signal) => { killed.push({ pgid, signal }); return true; },
    log: makeLog(),
  });

  assert.equal(readRow(db, REPO, 70).review_status, 'skipped');
  assert.equal(readRow(db, REPO, 69).review_status, 'reviewing');
  assert.deepEqual(killed, [{ pgid: 9001, signal: 'SIGKILL' }]);
});

test('capped reconciliation rotates unreadable closed claims and gives open claims a turn', async () => {
  const db = setupDb();
  seedReviewing(db, { prNumber: 69 });
  seedReviewing(db, { prNumber: 70, prState: 'closed', closedAt: '2026-05-11T05:19:00.000Z' });
  seedReviewing(db, { prNumber: 71, prState: 'closed', closedAt: '2026-05-11T05:19:00.000Z' });
  const probedClosed = [];
  const probedOpen = [];
  const options = {
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    maxRows: 1,
    shouldReconcileRow: () => true,
    fetchLivePrState: async (row) => {
      probedClosed.push(row.pr_number);
      throw new Error('GitHub unavailable');
    },
    fetchHeadSha: async (row) => { probedOpen.push(row.pr_number); return HEAD_SHA; },
    findPostedReview: async () => null,
    probeSession: () => ({ alive: true, matched: true }),
    log: makeLog(),
  };

  await reconcileReviewerSessions(options);
  assert.deepEqual(probedClosed, [70]);
  assert.deepEqual(probedOpen, []);
  await reconcileReviewerSessions(options);
  assert.deepEqual(probedClosed, [70]);
  assert.deepEqual(probedOpen, [69]);
  await reconcileReviewerSessions(options);
  assert.deepEqual(probedClosed, [70, 71]);
  assert.equal(readRow(db, REPO, 69).review_status, 'reviewing');
  assert.equal(readRow(db, REPO, 70).review_status, 'reviewing');
  assert.equal(readRow(db, REPO, 71).review_status, 'reviewing');
});

test('merged reviewing rows are skipped without killing an unmatched process group', async () => {
  const db = setupDb();
  seedReviewing(db, {
    prState: 'merged',
    mergedAt: '2026-05-11T05:19:00.000Z',
  });
  const killed = [];
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    probeSession: () => ({ alive: true, matched: false }),
    killProcessGroup: (pgid, signal) => killed.push({ pgid, signal }),
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'skipped');
  assert.deepEqual(killed, []);
  assert.match(log.lines.join('\n'), /kill_sent=false/);
});

test('merged reviewing rows with null pgid cancel a session process found by uuid', async () => {
  const db = setupDb();
  seedReviewing(db, {
    prState: 'merged',
    mergedAt: '2026-05-11T05:19:00.000Z',
    pgid: null,
    startedAt: null,
  });
  const killed = [];
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    findReviewerProcess: () => ({
      found: true,
      pid: 9202,
      pgid: 9202,
      command: 'node reviewer.mjs --reviewer-session-uuid session-70',
    }),
    probeSession: () => ({ alive: true, matched: true }),
    killProcessGroup: (pgid, signal) => killed.push({ pgid, signal }),
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'skipped');
  assert.deepEqual(killed, [{ pgid: 9202, signal: 'SIGKILL' }]);
  assert.match(log.lines.join('\n'), /pgid=9202/);
  assert.match(log.lines.join('\n'), /kill_sent=true/);
});

test('selective stale probing recovers only overdue reviewing rows during steady-state polls', async () => {
  const db = setupDb();
  seedReviewing(db, { prNumber: 70, startedAt: '2026-05-11T04:30:00.000Z', lastAttemptedAt: '2026-05-11T04:30:00.000Z' });
  seedReviewing(db, { prNumber: 71, sessionUuid: 'session-71', pgid: 9002, startedAt: '2026-05-11T05:18:00.000Z', lastAttemptedAt: '2026-05-11T05:18:00.000Z' });
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([
      { user: { login: 'codex-reviewer-lacey' }, submitted_at: '2026-05-11T05:13:09.000Z' },
    ]),
    now: new Date(FAILURE_AT),
    log,
    shouldReconcileRow: (row, now) => Date.parse(row.reviewer_started_at) <= (now.getTime() - (20 * 60 * 1000)),
    probeAlive: () => false,
    fetchHeadSha: async () => HEAD_SHA,
  });

  const staleRow = readRow(db, REPO, 70);
  const freshRow = readRow(db, REPO, 71);
  assert.equal(staleRow.review_status, 'posted');
  assert.equal(freshRow.review_status, 'reviewing');
  assert.match(log.lines.join('\n'), /reviewer_reattach_recovered/);
});

test('reattach posted review resets infra auto-recovery attempts', async () => {
  const db = setupDb();
  seedReviewing(db, { infraAutoRecoverAttempts: 3 });
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([
      { user: { login: 'codex-reviewer-lacey' }, submitted_at: '2026-05-11T05:13:09.000Z' },
    ]),
    now: new Date(FAILURE_AT),
    log,
    probeAlive: () => false,
    fetchHeadSha: async () => HEAD_SHA,
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'posted');
  assert.equal(row.infra_auto_recover_attempts, 0);
  assert.match(log.lines.join('\n'), /reviewer_reattach_recovered/);
});

test('stale-head alive reviewer requeues current head and clears runtime poison', async () => {
  const db = setupDb();
  seedReviewing(db, {
    reviewPopulationRetryAttempts: 2,
    reviewPopulationRetryLastAt: '2026-05-11T05:18:00.000Z',
    reviewPopulationRetryHeadSha: HEAD_SHA,
    quotaResetAtUtc: '2026-05-11T06:00:00.000Z',
    infraAutoRecoverAttempts: 2,
  });
  const killed = [];
  const log = makeLog();
  const settled = [];

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    probeSession: () => ({ alive: true, matched: true }),
    killProcessGroup: (pgid, signal) => killed.push({ pgid, signal }),
    fetchHeadSha: async () => 'def456',
    onTerminalDeadSession: async (event) => settled.push(event),
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'pending');
  assert.equal(row.review_attempts, 2);
  assert.equal(row.reviewer_session_uuid, null);
  assert.equal(row.reviewer_pgid, null);
  assert.equal(row.reviewer_started_at, null);
  assert.equal(row.reviewer_head_sha, null);
  assert.equal(row.reviewer_timeout_ms, null);
  assert.equal(row.reviewer_lease_expires_at, null);
  assert.equal(row.quota_reset_at_utc, null);
  assert.equal(row.infra_auto_recover_attempts, 0);
  assert.equal(row.review_population_retry_attempts, 0);
  assert.equal(row.review_population_retry_last_at, null);
  assert.equal(row.review_population_retry_head_sha, null);
  assert.deepEqual(killed, [{ pgid: 9001, signal: 'SIGKILL' }]);
  assert.deepEqual(
    settled.map(({ state, reason }) => ({ state, reason })),
    [{ state: 'cancelled', reason: 'stale-head-superseded' }]
  );
  assert.equal(row.failed_at, null);
  assert.equal(row.failure_message, null);
  assert.match(log.lines.join('\n'), /reviewer_reattach_invalidated/);
});

test('kills and fails (retryably) an overdue orphan only after proving exit and reprobe', async () => {
  // The 5h17m incident: a detached reviewer orphaned by a supervisor bounce has
  // no in-process timer left, so without this watchdog it runs unbounded and
  // pins the row in `reviewing` (blocking remediation rereview as
  // `review-in-flight`). started 05:10, now 05:45 = 35min > 20min deadline.
  const db = setupDb();
  seedReviewing(db, { reviewerTimeoutMs: 20 * 60 * 1000 });
  const killed = [];
  const log = makeLog();
  const settled = [];
  let probeCount = 0;

  await reconcileReviewerSessions({
    db,
    leaseRecoveryEnabled: false, // exercise the explicit off-mode (default is now on)
    octokit: makeOctokit([]), // no posted review
    now: new Date('2026-05-11T05:45:00.000Z'),
    log,
    probeSession: () => {
      probeCount += 1;
      return probeCount < 2
        ? { alive: true, matched: true }
        : { alive: false, matched: false };
    },
    killProcessGroup: (pgid, signal) => killed.push({ pgid, signal }),
    fetchHeadSha: async () => HEAD_SHA, // head unchanged
    onTerminalDeadSession: async (event) => settled.push(event),
    reviewerDeadlineMs: 20 * 60 * 1000,
    sleep: async () => {},
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'failed', 'overdue orphan fails retryably');
  assert.notEqual(row.review_status, 'failed-orphan', 'no human needed: it never posted a review');
  assert.equal(row.review_attempts, 3);
  assert.deepEqual(killed, [{ pgid: 9001, signal: 'SIGTERM' }]);
  assert.deepEqual(
    settled.map(({ state, reason }) => ({ state, reason })),
    [{ state: 'failed', reason: 'deadline-exceeded' }]
  );
  assert.match(row.failure_message, /exceeded its persisted launch timeout/);
  assert.match(log.lines.join('\n'), /reviewer_reattach_deadline_exceeded/);
}, { timeout: 10_000 });

test('kills and requeues an overdue orphan to pending when lease recovery is enabled', async () => {
  const db = setupDb();
  seedReviewing(db, {
    reviewerTimeoutMs: 20 * 60 * 1000,
    reviewerLeaseExpiresAt: '2026-05-11T05:30:00.000Z',
  });
  const killed = [];
  const log = makeLog();
  const settled = [];
  let probeCount = 0;

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date('2026-05-11T05:45:00.000Z'),
    log,
    probeSession: () => {
      probeCount += 1;
      return probeCount < 2
        ? { alive: true, matched: true }
        : { alive: false, matched: false };
    },
    killProcessGroup: (pgid, signal) => killed.push({ pgid, signal }),
    fetchHeadSha: async () => HEAD_SHA,
    onTerminalDeadSession: async (event) => settled.push(event),
    leaseRecoveryEnabled: true,
    reviewerDeadlineMs: 20 * 60 * 1000,
    sleep: async () => {},
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'pending');
  assert.equal(row.review_attempts, 3);
  assert.deepEqual(killed, [{ pgid: 9001, signal: 'SIGTERM' }]);
  assert.deepEqual(
    settled.map(({ state, reason }) => ({ state, reason })),
    [{ state: 'cancelled', reason: 'deadline-exceeded' }]
  );
  assert.match(row.failure_message, /^\[reviewer-timeout\]/);
  assert.match(log.lines.join('\n'), /reviewer_reattach_deadline_requeued/);
}, { timeout: 10_000 });

test('REVIEWERLEASECAP-02: reattach reclaims a historical 14-hour lease at the shared ceiling', async () => {
  const db = setupDb();
  seedReviewing(db, {
    reviewerTimeoutMs: 14 * 60 * 60 * 1000,
    reviewerLeaseExpiresAt: '2026-05-11T19:10:00.000Z',
  });
  const killed = [];
  const log = makeLog();
  const settled = [];
  let probeCount = 0;

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date('2026-05-11T08:11:00.000Z'),
    log,
    probeSession: () => {
      probeCount += 1;
      return probeCount < 2
        ? { alive: true, matched: true }
        : { alive: false, matched: false };
    },
    killProcessGroup: (pgid, signal) => killed.push({ pgid, signal }),
    fetchHeadSha: async () => HEAD_SHA,
    onTerminalDeadSession: async (event) => settled.push(event),
    leaseRecoveryEnabled: true,
    reviewerDeadlineMs: 20 * 60 * 1000,
    sleep: async () => {},
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'pending');
  assert.equal(row.review_attempts, 3);
  assert.deepEqual(killed, [{ pgid: 9001, signal: 'SIGTERM' }]);
  assert.deepEqual(
    settled.map(({ state, reason }) => ({ state, reason })),
    [{ state: 'cancelled', reason: 'deadline-exceeded' }]
  );
  assert.match(row.failure_message, /^\[reviewer-timeout\]/);
  assert.match(log.lines.join('\n'), /reviewer_reattach_deadline_requeued/);
}, { timeout: 10_000 });

test('does not kill a within-deadline reattached orphan', async () => {
  // started 05:10, now 05:25 = 15min < 20min deadline → genuine reattach.
  const db = setupDb();
  seedReviewing(db);
  const killed = [];
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date('2026-05-11T05:25:00.000Z'),
    log,
    probeSession: () => ({ alive: true, matched: true }),
    killProcessGroup: (pgid, signal) => killed.push({ pgid, signal }),
    fetchHeadSha: async () => HEAD_SHA,
    reviewerDeadlineMs: 20 * 60 * 1000,
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'reviewing', 'within-deadline orphan stays reattached');
  assert.deepEqual(killed, [], 'no kill before the deadline');
  assert.match(log.lines.join('\n'), /reviewer_reattach_alive/);
});

test('overdue orphan without a persisted launch timeout becomes sticky instead of guessing from current env', async () => {
  const db = setupDb();
  seedReviewing(db);
  const killed = [];
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date('2026-05-11T05:45:00.000Z'),
    log,
    probeSession: () => ({ alive: true, matched: true }),
    killProcessGroup: (pgid, signal) => killed.push({ pgid, signal }),
    fetchHeadSha: async () => HEAD_SHA,
    reviewerDeadlineMs: 20 * 60 * 1000,
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'failed-orphan');
  assert.deepEqual(killed, []);
  assert.match(row.failure_message, /launch timeout was not persisted/);
  assert.match(log.lines.join('\n'), /reviewer_reattach_missing_timeout/);
});

test('overdue orphan stays sticky when a late review appears during recovery', async () => {
  const db = setupDb();
  seedReviewing(db, { reviewerTimeoutMs: 20 * 60 * 1000 });
  const killed = [];
  const log = makeLog();
  let probeCount = 0;
  let reviewProbeCount = 0;

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date('2026-05-11T05:45:00.000Z'),
    log,
    probeSession: () => {
      probeCount += 1;
      return probeCount < 2
        ? { alive: true, matched: true }
        : { alive: false, matched: false };
    },
    killProcessGroup: (pgid, signal) => killed.push({ pgid, signal }),
    fetchHeadSha: async () => HEAD_SHA,
    findPostedReview: async () => {
      reviewProbeCount += 1;
      return reviewProbeCount < 2
        ? null
        : { submitted_at: '2026-05-11T05:44:59.000Z' };
    },
    reviewerDeadlineMs: 20 * 60 * 1000,
    sleep: async () => {},
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'failed-orphan');
  assert.deepEqual(killed, [{ pgid: 9001, signal: 'SIGTERM' }]);
  assert.match(row.failure_message, /posted a GitHub review/);
  assert.match(log.lines.join('\n'), /reviewer_reattach_deadline_posted_during_recovery/);
});

test('overdue orphan recovery force-refreshes the cached GitHub review probe before retrying', async () => {
  const db = setupDb();
  seedReviewing(db, { reviewerTimeoutMs: 20 * 60 * 1000 });
  const killed = [];
  const log = makeLog();
  let probeCount = 0;
  const octokit = makeOctokit((callCount) => (
    callCount === 1
      ? []
      : [{ user: { login: 'codex-reviewer-lacey' }, submitted_at: '2026-05-11T05:44:59.000Z' }]
  ));

  await reconcileReviewerSessions({
    db,
    octokit,
    now: new Date('2026-05-11T05:45:00.000Z'),
    log,
    probeSession: () => {
      probeCount += 1;
      return probeCount < 2
        ? { alive: true, matched: true }
        : { alive: false, matched: false };
    },
    killProcessGroup: (pgid, signal) => killed.push({ pgid, signal }),
    fetchHeadSha: async () => HEAD_SHA,
    sleep: async () => {},
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'failed-orphan');
  assert.equal(octokit.calls.length, 2, 'post-kill safety check must hit GitHub again');
  assert.deepEqual(killed, [{ pgid: 9001, signal: 'SIGTERM' }]);
  assert.match(row.failure_message, /posted a GitHub review/);
});

test('overdue orphan recovery waits through bounded late-review reprobes before retrying', async () => {
  const db = setupDb();
  seedReviewing(db, { reviewerTimeoutMs: 20 * 60 * 1000 });
  const killed = [];
  const sleeps = [];
  const log = makeLog();
  let processProbeCount = 0;
  let reviewProbeCount = 0;

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date('2026-05-11T05:45:00.000Z'),
    log,
    probeSession: () => {
      processProbeCount += 1;
      return processProbeCount < 2
        ? { alive: true, matched: true }
        : { alive: false, matched: false };
    },
    killProcessGroup: (pgid, signal) => killed.push({ pgid, signal }),
    fetchHeadSha: async () => HEAD_SHA,
    findPostedReview: async () => {
      reviewProbeCount += 1;
      return reviewProbeCount < 4
        ? null
        : { submitted_at: '2026-05-11T05:44:59.000Z' };
    },
    reviewerDeadlineMs: 20 * 60 * 1000,
    postKillReviewReprobeDelaysMs: [25, 50, 75],
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'failed-orphan');
  assert.deepEqual(killed, [{ pgid: 9001, signal: 'SIGTERM' }]);
  assert.deepEqual(sleeps, [200, 25, 50]);
  assert.equal(reviewProbeCount, 4, 'late review must be checked after the delayed reprobe window');
  assert.match(row.failure_message, /posted a GitHub review/);
});

test('overdue orphan stays sticky when recovery cannot prove the process died', async () => {
  const db = setupDb();
  seedReviewing(db, { reviewerTimeoutMs: 20 * 60 * 1000 });
  const killed = [];
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date('2026-05-11T05:45:00.000Z'),
    log,
    probeSession: () => ({ alive: true, matched: true }),
    killProcessGroup: (pgid, signal) => killed.push({ pgid, signal }),
    fetchHeadSha: async () => HEAD_SHA,
    reviewerDeadlineMs: 20 * 60 * 1000,
    sleep: async () => {},
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'failed-orphan');
  assert.deepEqual(killed, [
    { pgid: 9001, signal: 'SIGTERM' },
    { pgid: 9001, signal: 'SIGKILL' },
  ]);
  assert.match(row.failure_message, /could not prove the process exited cleanly/);
  assert.match(log.lines.join('\n'), /reviewer_reattach_deadline_recovery_inconclusive/);
});

test('recovers a dead reviewer when GitHub has a posted review from this bot since start', async () => {
  const db = setupDb();
  seedReviewing(db, { reviewer: 'codex' });
  const postedAt = '2026-05-11T05:13:09.000Z';
  const octokit = makeOctokit([
    { user: { login: 'human-reviewer' }, submitted_at: postedAt },
    { user: { login: 'codex-reviewer-lacey' }, submitted_at: '2026-05-11T05:09:59.000Z' },
    { user: { login: 'codex-reviewer-lacey' }, submitted_at: postedAt },
  ]);
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit,
    now: new Date(FAILURE_AT),
    log,
    probeAlive: () => false,
    fetchHeadSha: async () => HEAD_SHA,
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'posted');
  assert.equal(row.posted_at, postedAt);
  assert.equal(row.review_attempts, 3);
  assert.equal(octokit.calls.length, 1, 'review probe is cached for this startup pass');
  assert.match(log.lines.join('\n'), /reviewer_reattach_recovered/);
});

test('review probe with no start time selects the newest bot review', async () => {
  const octokit = makeOctokit([
    {
      user: { login: 'codex-reviewer-lacey' },
      submitted_at: '2026-05-11T04:00:00.000Z',
      commit_id: 'old-head',
    },
    {
      user: { login: 'codex-reviewer-lacey' },
      submitted_at: '2026-05-11T05:13:09.000Z',
      commit_id: HEAD_SHA,
    },
  ]);
  const findPostedReview = makeReviewPostedProbe(octokit);

  const review = await findPostedReview({
    builderTag: 'grok',
    repo: REPO,
    pr_number: PR,
    reviewer: 'codex',
    reviewer_started_at: null,
  });

  assert.equal(review.submitted_at, '2026-05-11T05:13:09.000Z');
  assert.equal(review.commit_id, HEAD_SHA);
});

test('dead stale-head reviewer is requeued without recovering stale posted review', async () => {
  const db = setupDb();
  seedReviewing(db, {
    reviewer: 'codex',
    reviewPopulationRetryAttempts: 2,
    reviewPopulationRetryLastAt: '2026-05-11T05:18:00.000Z',
    reviewPopulationRetryHeadSha: HEAD_SHA,
    infraAutoRecoverAttempts: 2,
  });
  const octokit = makeOctokit([
    { user: { login: 'codex-reviewer-lacey' }, submitted_at: '2026-05-11T05:13:09.000Z' },
  ]);
  const log = makeLog();
  const settled = [];

  await reconcileReviewerSessions({
    db,
    octokit,
    now: new Date(FAILURE_AT),
    log,
    probeAlive: () => false,
    fetchHeadSha: async () => 'def456',
    onTerminalDeadSession: async (event) => settled.push(event),
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'pending');
  assert.equal(row.review_attempts, 2);
  assert.equal(row.posted_at, null);
  assert.equal(row.reviewer_session_uuid, null);
  assert.equal(row.reviewer_head_sha, null);
  assert.equal(row.infra_auto_recover_attempts, 0);
  assert.equal(row.review_population_retry_attempts, 0);
  assert.equal(row.review_population_retry_last_at, null);
  assert.equal(row.review_population_retry_head_sha, null);
  assert.deepEqual(
    settled.map(({ state, reason }) => ({ state, reason })),
    [{ state: 'cancelled', reason: 'stale-head-superseded' }]
  );
  assert.equal(octokit.calls.length, 0, 'head mismatch must fail before review-list probing');
  assert.equal(row.failed_at, null);
  assert.equal(row.failure_message, null);
  assert.match(log.lines.join('\n'), /reviewer_reattach_invalidated/);
});

test('full first review page without paginate becomes sticky probe failure', async () => {
  const db = setupDb();
  seedReviewing(db, { reviewer: 'codex' });
  const octokit = makeOctokit(Array.from({ length: 100 }, (_, index) => ({
    user: { login: index === 99 ? 'codex-reviewer-lacey' : 'human-reviewer' },
    submitted_at: '2026-05-11T05:13:09.000Z',
  })));
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit,
    now: new Date(FAILURE_AT),
    log,
    probeAlive: () => false,
    fetchHeadSha: async () => HEAD_SHA,
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'failed-orphan');
  assert.equal(row.posted_at, null);
  assert.match(row.failure_message, /review probe failed: review probe truncated/);
  assert.match(log.lines.join('\n'), /reviewer_reattach_review_probe_failed/);
});

test('reattach reconciliation can cap stale rows per poll', async () => {
  const db = setupDb();
  seedReviewing(db, { prNumber: 70, sessionUuid: 'session-70', pgid: 9001 });
  seedReviewing(db, { prNumber: 71, sessionUuid: 'session-71', pgid: 9002 });
  const log = makeLog();

  const result = await reconcileReviewerSessions({
    db,
    leaseRecoveryEnabled: false, // exercise the explicit off-mode (default is now on)
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    maxRows: 1,
    shouldReconcileRow: () => true,
    probeAlive: () => false,
    fetchHeadSha: async () => HEAD_SHA,
  });

  assert.deepEqual(result, { reconciled: 1, skipped: 1 });
  assert.equal(readRow(db, REPO, 70).review_status, 'failed');
  assert.equal(readRow(db, REPO, 71).review_status, 'reviewing');
});

test('requeues a dead reviewer to pending BY DEFAULT (lease recovery on) so a bounce does not orphan the ticket', async () => {
  const db = setupDb();
  seedReviewing(db, { reviewer: 'claude' });
  const log = makeLog();
  const settled = [];

  // No leaseRecoveryEnabled option: exercises the graduated default (true).
  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    onTerminalDeadSession: async (event) => settled.push(event),
    probeAlive: () => false,
    fetchHeadSha: async () => HEAD_SHA,
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'pending'); // reclaimable by the claim CAS, not sticky 'failed'
  assert.equal(row.infra_auto_recover_attempts, 1);
  assert.deepEqual(
    settled.map(({ state, reason }) => ({ state, reason })),
    [{ state: 'cancelled', reason: 'dead-no-review' }]
  );
});

test('quarantines a repeatedly crashing reviewer when the lease recovery cap is exhausted', async () => {
  const db = setupDb();
  seedReviewing(db, { reviewer: 'claude', infraAutoRecoverAttempts: 3 });
  const log = makeLog();
  const settled = [];

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    onTerminalDeadSession: async (event) => settled.push(event),
    probeAlive: () => false,
    fetchHeadSha: async () => HEAD_SHA,
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'failed');
  assert.equal(row.infra_auto_recover_attempts, 3);
  assert.match(row.failure_message, /^\[reviewer-lease-recovery-cap\]/);
  assert.deepEqual(
    settled.map(({ state, reason }) => ({ state, reason })),
    [{ state: 'failed', reason: 'dead-no-review' }]
  );
  assert.match(log.lines.join('\n'), /reviewer_lease_recovery_cap_exhausted/);
});

test('marks a dead reviewer without a GitHub review as retryable failed', async () => {
  const db = setupDb();
  seedReviewing(db, { reviewer: 'claude' });
  const log = makeLog();
  const settled = [];

  await reconcileReviewerSessions({
    db,
    leaseRecoveryEnabled: false, // exercise the explicit off-mode (default is now on)
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    onTerminalDeadSession: async (event) => settled.push(event),
    probeAlive: () => false,
    fetchHeadSha: async () => HEAD_SHA,
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'failed');
  assert.notEqual(row.review_status, 'failed-orphan');
  assert.equal(row.review_attempts, 3);
  assert.deepEqual(
    settled.map(({ state, reason }) => ({ state, reason })),
    [{ state: 'failed', reason: 'dead-no-review' }]
  );
  assert.match(row.failure_message, /no GitHub review was found from lacey-claude-reviewer\[bot\]/);
  assert.match(log.lines.join('\n'), /reviewer_reattach_dead/);
});

test('requeues a dead reviewer without a GitHub review when lease recovery is enabled', async () => {
  const db = setupDb();
  seedReviewing(db, {
    reviewer: 'claude',
    reviewerLeaseExpiresAt: '2026-05-11T05:15:00.000Z',
  });
  const log = makeLog();
  const settled = [];

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    onTerminalDeadSession: async (event) => settled.push(event),
    probeAlive: () => false,
    fetchHeadSha: async () => HEAD_SHA,
    leaseRecoveryEnabled: true,
    shouldReconcileRow: (row, now) => Date.parse(row.reviewer_lease_expires_at) <= now.getTime(),
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'pending');
  assert.equal(row.infra_auto_recover_attempts, 1);
  assert.equal(row.review_attempts, 3);
  assert.deepEqual(
    settled.map(({ state, reason }) => ({ state, reason })),
    [{ state: 'cancelled', reason: 'dead-no-review' }]
  );
  assert.match(row.failure_message, /no GitHub review was found from lacey-claude-reviewer\[bot\]/);
  assert.match(log.lines.join('\n'), /reviewer_reattach_requeued/);
});

test('pre-existing reviewing rows without reviewer_session_uuid use legacy failed-orphan marking', async () => {
  const db = setupDb();
  seedReviewing(db, { sessionUuid: null, pgid: null });
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    probeAlive: () => {
      throw new Error('legacy rows should not probe pgid');
    },
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'failed-orphan');
  assert.equal(row.review_attempts, 3);
  assert.equal(row.failure_message, LEGACY_ORPHAN_FAILURE_MESSAGE);
  assert.match(log.lines.join('\n'), /Orphan reviewer detected/);
});

test('posted review from a live owner is left for the reviewer to finish follow-up queueing', async () => {
  const db = setupDb();
  seedReviewing(db, { reviewer: 'codex' });
  const log = makeLog();
  const findings = [];
  const killed = [];

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([
      { user: { login: 'codex-reviewer-lacey' }, submitted_at: '2026-05-11T05:13:09.000Z' },
    ]),
    now: new Date(FAILURE_AT),
    log,
    probeSession: () => ({ alive: true, matched: true }),
    killProcessGroup: (pgid, signal) => killed.push({ pgid, signal }),
    fetchHeadSha: async () => HEAD_SHA,
    postedReviewCleanupRecheckDelaysMs: [0],
    onCleanupFinding: async (finding) => findings.push(finding),
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'reviewing');
  assert.equal(row.review_attempts, 2);
  assert.equal(row.failure_message, null);
  assert.deepEqual(findings, []);
  assert.deepEqual(killed, []);
  assert.match(log.lines.join('\n'), /reviewer_reattach_posted_live_owner_retained/);
});

test('posted review cleanup default budget does not block the watcher poll', () => {
  assert.deepEqual(POSTED_REVIEW_CLEANUP_RECHECK_DELAYS_MS, [0]);
});

test('posted review from a still-live owner does not produce a cleanup finding', async () => {
  const db = setupDb();
  seedReviewing(db, { reviewer: 'codex' });
  const findings = [];
  const killed = [];

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([
      { user: { login: 'codex-reviewer-lacey' }, submitted_at: '2026-05-11T05:13:09.000Z' },
    ]),
    now: new Date(FAILURE_AT),
    log: makeLog(),
    probeSession: () => ({ alive: true, matched: true }),
    killProcessGroup: (pgid, signal) => killed.push({ pgid, signal }),
    fetchHeadSha: async () => HEAD_SHA,
    postedReviewCleanupRecheckDelaysMs: [0, 0],
    onCleanupFinding: async (finding) => findings.push(finding),
  });

  assert.equal(readRow(db).review_status, 'reviewing');
  assert.deepEqual(killed, []);
  assert.deepEqual(findings, []);
});

test('posted review with a same-head pass artifact still leaves the live owner running', async () => {
  const db = setupDb();
  seedReviewing(db, { reviewer: 'codex' });
  seedReviewerPassArtifact(db);
  const findings = [];
  const killed = [];

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([
      { user: { login: 'codex-reviewer-lacey' }, submitted_at: '2026-05-11T05:13:09.000Z' },
    ]),
    now: new Date(FAILURE_AT),
    log: makeLog(),
    probeSession: () => ({ alive: true, matched: true }),
    killProcessGroup: (pgid, signal) => killed.push({ pgid, signal }),
    fetchHeadSha: async () => HEAD_SHA,
    postedReviewCleanupRecheckDelaysMs: [0],
    onCleanupFinding: async (finding) => findings.push(finding),
  });

  assert.equal(readRow(db).review_status, 'reviewing');
  assert.deepEqual(killed, []);
  assert.deepEqual(findings, []);
});

test('posted review with a live owner does not run a recycled-process cleanup probe', async () => {
  const db = setupDb();
  seedReviewing(db, { reviewer: 'codex' });
  const findings = [];
  const killed = [];
  let probes = 0;

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([
      { user: { login: 'codex-reviewer-lacey' }, submitted_at: '2026-05-11T05:13:09.000Z' },
    ]),
    now: new Date(FAILURE_AT),
    log: makeLog(),
    probeSession: () => ({ alive: true, matched: probes++ === 0 }),
    killProcessGroup: (pgid, signal) => killed.push({ pgid, signal }),
    fetchHeadSha: async () => HEAD_SHA,
    postedReviewCleanupRecheckDelaysMs: [0],
    onCleanupFinding: async (finding) => findings.push(finding),
  });

  assert.equal(readRow(db).review_status, 'reviewing');
  assert.deepEqual(killed, []);
  assert.deepEqual(findings, []);
});

test('dead posted recovery CAS loses cleanly to the reviewer completion writer', async () => {
  const db = setupDb();
  seedReviewing(db, { reviewer: 'codex' });
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([
      { user: { login: 'codex-reviewer-lacey' }, submitted_at: '2026-05-11T05:13:09.000Z' },
    ]),
    now: new Date(FAILURE_AT),
    log,
    probeSession: () => ({ alive: false, matched: true }),
    fetchHeadSha: async () => HEAD_SHA,
    postedReviewCleanupRecheckDelaysMs: [0],
    onTerminalDeadSession: async () => {
      db.prepare(
        `UPDATE reviewed_prs
            SET review_status = 'posted',
                posted_at = ?,
                review_attempts = review_attempts + 1
          WHERE repo = ? AND pr_number = ?`
      ).run('2026-05-11T05:13:09.000Z', REPO, PR);
    },
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'posted');
  assert.equal(row.review_attempts, 3);
  assert.match(log.lines.join('\n'), /reviewer_reattach_recovered_cas_miss/);
});

test('claimed rows with null pgid adopt a live run-state pgid after watcher bounce', async () => {
  const db = setupDb();
  seedReviewing(db, { pgid: null });
  const rootDir = mkdtempSync(join(tmpdir(), 'reviewer-reattach-adopt-'));
  writeReviewerRunRecord(rootDir, {
    sessionUuid: 'session-70',
    subjectContext: { builderTag: 'grok' },
    runtime: 'cli-direct',
    state: 'heartbeating',
    pgid: 9001,
    spawnedAt: STARTED_AT,
    lastHeartbeatAt: STARTED_AT,
    reattachToken: 'session-70',
  });
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    rootDir,
    now: new Date(FAILURE_AT),
    log,
    probeSession: () => ({ alive: true, matched: true }),
    fetchHeadSha: async () => HEAD_SHA,
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'reviewing');
  assert.equal(row.reviewer_pgid, 9001);
  assert.equal(row.review_attempts, 2);
  assert.match(log.lines.join('\n'), /reviewer_reattach_adopted_run_state/);
  assert.match(log.lines.join('\n'), /reviewer_reattach_alive/);
});

test('claimed rows with null pgid auto-rearm when no live run-state or GitHub review exists', async () => {
  const db = setupDb();
  seedReviewing(db, { pgid: null, startedAt: null });
  const log = makeLog();
  const settled = [];

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    findReviewerProcess: noReviewerProcessFound,
    fetchHeadSha: async () => HEAD_SHA,
    onTerminalDeadSession: async (event) => settled.push(event),
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'pending');
  assert.equal(row.review_attempts, 3);
  assert.match(row.failure_message, /no live reviewer process group was found/);
  assert.deepEqual(
    settled.map(({ state, reason }) => ({ state, reason })),
    [{ state: 'cancelled', reason: 'missing-pgid-no-live-reviewer' }]
  );
  assert.match(log.lines.join('\n'), /reviewer_reattach_null_pgid_requeued/);
  assert.deepEqual(
    db.prepare(
      `SELECT event_type, reason FROM review_latency_events WHERE repo = ? AND pr_number = ?`
    ).all(REPO, PR),
    [{ event_type: 'reviewer_reaped', reason: 'missing-pgid-no-live-reviewer' }]
  );

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    fetchHeadSha: async () => HEAD_SHA,
  });
  assert.equal(
    db.prepare(`SELECT COUNT(*) AS count FROM review_latency_events WHERE event_type = 'reviewer_reaped'`).get().count,
    1,
    'repeat reconciliation is idempotent'
  );
});

test('claimed rows with null pgid use quarantine-only failure text when the recovery cap is exhausted', async () => {
  const db = setupDb();
  seedReviewing(db, { pgid: null, startedAt: null, infraAutoRecoverAttempts: 3 });
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    findReviewerProcess: noReviewerProcessFound,
    fetchHeadSha: async () => HEAD_SHA,
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'failed');
  assert.match(row.failure_message, /no live reviewer process group was found/);
  assert.match(row.failure_message, /leaving the review failed for operator inspection/);
  assert.doesNotMatch(row.failure_message, /re-arm/i);
});

test('claimed rows with null pgid stay reviewing while launch guard window is active', async () => {
  const db = setupDb();
  seedReviewing(db, {
    runState: 'launching',
    pgid: null,
    lastAttemptedAt: '2026-05-11T05:19:00.000Z',
    startedAt: null,
    reviewerTimeoutMs: 20 * 60 * 1000,
  });
  const log = makeLog();
  let headProbeCount = 0;
  let reviewProbeCount = 0;

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    findReviewerProcess: noReviewerProcessFound,
    fetchHeadSha: async () => {
      headProbeCount += 1;
      return HEAD_SHA;
    },
    findPostedReview: async () => {
      reviewProbeCount += 1;
      return null;
    },
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'reviewing');
  assert.equal(row.review_attempts, 2);
  assert.equal(row.failure_message, null);
  assert.equal(headProbeCount, 0, 'active guard must avoid head probing');
  assert.equal(reviewProbeCount, 0, 'active guard must avoid review probing');
  assert.match(log.lines.join('\n'), /reviewer_reattach_null_pgid_guard_active/);
});

function seedDurableBuilderContext(db, builderTag, sessionUuid = 'session-70') {
  db.prepare(`INSERT INTO reviewer_passes
    (repo, pr_number, attempt_number, reviewer_class, pass_kind, started_at, status, metadata_json)
    VALUES (?, ?, 2, 'codex', 'first-pass', ?, 'running', ?)`)
    .run(REPO, PR, STARTED_AT, JSON.stringify({ builderTag, reviewerSessionUuid: sessionUuid }));
}

for (const [recordKind, durableBuilder] of [
  ['missing', null], ['incomplete', null],
  ['missing', 'claude-code'], ['incomplete', 'claude-code'],
]) {
  test(`${recordKind} launch record with durable builder ${durableBuilder} waits, then retries without family orphaning`, async () => {
    const db = setupDb();
    seedReviewing(db, { pgid: null, startedAt: null, reviewerTimeoutMs: 120_000 });
    if (durableBuilder) seedDurableBuilderContext(db, durableBuilder);
    const rootDir = roots.get(db);
    if (recordKind === 'missing') {
      rmSync(join(rootDir, 'data', 'reviewer-runs', 'session-70.json'));
    } else {
      writeReviewerRunRecord(rootDir, {
        sessionUuid: 'session-70', state: 'launching', spawnedAt: STARTED_AT,
      });
    }
    let probes = 0;
    const options = {
      db, octokit: makeOctokit([]), log: makeLog(),
      findReviewerProcess: noReviewerProcessFound,
      fetchHeadSha: async () => { probes += 1; return HEAD_SHA; },
    };
    await reconcileReviewerSessions({ ...options, now: new Date(Date.parse(STARTED_AT) + 30_000) });
    assert.equal(readRow(db).review_status, 'reviewing');
    assert.equal(readRow(db).failure_message, null);
    assert.equal(probes, 0);

    await reconcileReviewerSessions({ ...options, now: new Date(FAILURE_AT) });
    assert.equal(readRow(db).review_status, 'pending');
    assert.equal(readRow(db).review_attempts, 3);
    assert.match(readRow(db).failure_message, /no live reviewer process group/);
    assert.doesNotMatch(readRow(db).failure_message, /family/);
  });
}

test('incomplete expired launch with exhausted recovery uses ordinary failed disposition', async () => {
  const db = setupDb();
  seedReviewing(db, { pgid: null, startedAt: null, infraAutoRecoverAttempts: 3 });
  writeReviewerRunRecord(roots.get(db), { sessionUuid: 'session-70', state: 'failed', spawnedAt: STARTED_AT });
  await reconcileReviewerSessions({
    db, octokit: makeOctokit([]), now: new Date(FAILURE_AT), log: makeLog(),
    findReviewerProcess: noReviewerProcessFound, fetchHeadSha: async () => HEAD_SHA,
  });
  assert.equal(readRow(db).review_status, 'failed');
  assert.match(readRow(db).failure_message, /reviewer-lease-recovery-cap/);
  assert.doesNotMatch(readRow(db).failure_message, /family/);
});

test('reattach recovers the builder from the same session durable pass before adopting a live process', async () => {
  const db = setupDb();
  seedReviewing(db, { pgid: null, startedAt: null });
  seedDurableBuilderContext(db, 'claude');
  writeReviewerRunRecord(roots.get(db), { sessionUuid: 'session-70', state: 'launching', spawnedAt: STARTED_AT });
  let recoveredBuilder;
  await reconcileReviewerSessions({
    db, octokit: makeOctokit([]), now: new Date(FAILURE_AT), log: makeLog(),
    findReviewerProcess: () => ({ found: true, pgid: 9001 }),
    probeSession: row => { recoveredBuilder = row.builderTag; return { alive: true, matched: true }; },
    fetchHeadSha: async () => HEAD_SHA,
  });
  assert.equal(recoveredBuilder, 'claude-code');
  assert.equal(readRow(db).review_status, 'reviewing');
  assert.equal(readRow(db).reviewer_pgid, 9001);
});

for (const passKind of ['first-pass', 'rereview', 're-review']) {
  for (const sessionKey of ['reviewerSessionUuid', 'sessionUuid', 'session_uuid']) {
    test(`durable ${passKind} context matches ${sessionKey} despite newer unrelated or corrupt passes`, async () => {
      const db = setupDb();
      seedReviewing(db, { pgid: null, startedAt: null });
      rmSync(join(roots.get(db), 'data', 'reviewer-runs', 'session-70.json'));
      seedReviewerPassArtifact(db, {
        passKind, attemptNumber: 1, ghCommentId: 'IC_1',
        metadataJson: JSON.stringify({ [sessionKey]: 'session-70', subjectContext: { builderTag: 'claude' } }),
      });
      seedReviewerPassArtifact(db, {
        passKind, attemptNumber: 2, ghCommentId: 'IC_2',
        metadataJson: JSON.stringify({ [sessionKey]: 'another-session', builderTag: 'codex' }),
      });
      seedReviewerPassArtifact(db, { passKind, attemptNumber: 3, ghCommentId: 'IC_3', metadataJson: '{broken' });
      seedReviewerPassArtifact(db, {
        passKind, attemptNumber: 4, ghCommentId: 'IC_4',
        metadataJson: JSON.stringify({ [sessionKey]: 'session-70' }),
      });
      await reconcileReviewerSessions({
        db, octokit: makeOctokit([]), now: new Date(FAILURE_AT), log: makeLog(),
        findReviewerProcess: noReviewerProcessFound, fetchHeadSha: async () => HEAD_SHA,
        findPostedReview: async () => ({ commit_id: HEAD_SHA, submitted_at: FAILURE_AT }),
      });
      assert.equal(readRow(db).review_status, 'posted');
    });
  }
}

test('durable lookup compiles once across ticks and reads newly written context', async () => {
  const db = setupDb();
  seedReviewing(db, { pgid: null, startedAt: null });
  rmSync(join(roots.get(db), 'data', 'reviewer-runs', 'session-70.json'));
  const prepare = db.prepare.bind(db);
  let compilations = 0;
  db.prepare = sql => {
    if (sql.includes('SELECT metadata_json FROM reviewer_passes')) compilations += 1;
    return prepare(sql);
  };
  const options = {
    db, octokit: makeOctokit([]), log: makeLog(), findReviewerProcess: noReviewerProcessFound,
    fetchHeadSha: async () => HEAD_SHA,
    findPostedReview: async () => ({ commit_id: HEAD_SHA, submitted_at: FAILURE_AT }),
  };
  await reconcileReviewerSessions({ ...options, now: new Date(Date.parse(STARTED_AT) + 30_000) });
  assert.equal(readRow(db).review_status, 'reviewing');
  seedDurableBuilderContext(db, 'claude-code');
  await reconcileReviewerSessions({ ...options, now: new Date(FAILURE_AT) });
  assert.equal(readRow(db).review_status, 'posted', 'statement reuse must not cache absent context');
  assert.equal(compilations, 1);
});

for (const pgid of [null, 9001]) {
  for (const recordKind of ['missing', 'incomplete']) {
    test(`posted review with ${recordKind} builder context and pgid ${pgid} requires operator verification`, async () => {
      const db = setupDb();
      seedReviewing(db, { pgid, startedAt: pgid === null ? null : STARTED_AT });
      if (recordKind === 'missing') {
        rmSync(join(roots.get(db), 'data', 'reviewer-runs', 'session-70.json'));
      } else {
        writeReviewerRunRecord(roots.get(db), { sessionUuid: 'session-70', state: 'completed' });
      }
      let completions = 0;
      await reconcileReviewerSessions({
        db, octokit: makeOctokit([]), now: new Date(FAILURE_AT), log: makeLog(),
        probeAlive: () => false, findReviewerProcess: noReviewerProcessFound,
        fetchHeadSha: async () => HEAD_SHA,
        findPostedReview: async () => ({ commit_id: HEAD_SHA, submitted_at: FAILURE_AT }),
        onTerminalDeadSession: async () => { completions += 1; },
      });
      assert.equal(readRow(db).review_status, 'failed-orphan');
      assert.match(readRow(db).failure_message, /family could not be verified as eligible/);
      assert.equal(readRow(db).posted_at, null);
      assert.equal(completions, 0, 'unverified reviews must not complete the runtime pass');
    });
  }
}

test('durable builder context from another session cannot turn an unresolved launch into a family refusal', async () => {
  const db = setupDb();
  seedReviewing(db, { pgid: null, startedAt: null });
  seedDurableBuilderContext(db, 'codex', 'previous-session');
  rmSync(join(roots.get(db), 'data', 'reviewer-runs', 'session-70.json'));
  await reconcileReviewerSessions({
    db, octokit: makeOctokit([]), now: new Date(FAILURE_AT), log: makeLog(),
    findReviewerProcess: noReviewerProcessFound, fetchHeadSha: async () => HEAD_SHA,
  });
  assert.equal(readRow(db).review_status, 'pending');
});

test('complete same-family record remains a sticky family orphan before any posted settlement', async () => {
  const db = setupDb();
  seedReviewing(db, { builderClass: 'codex' });
  let probes = 0;
  await reconcileReviewerSessions({
    db, octokit: makeOctokit([]), now: new Date(FAILURE_AT), log: makeLog(),
    findPostedReview: async () => { probes += 1; throw new Error('must refuse before settlement'); },
  });
  assert.equal(readRow(db).review_status, 'failed-orphan');
  assert.equal(readRow(db).failure_message,
    'Builder or reviewer family could not be verified as eligible; operator must verify before retrying.');
  assert.equal(probes, 0);
});

test('known refused pair with null pgid waits through launch guard before sticky refusal', async () => {
  const db = setupDb();
  seedReviewing(db, {
    builderClass: 'codex', runState: 'launching', pgid: null, startedAt: null, reviewerTimeoutMs: 120_000,
  });
  const options = {
    db, octokit: makeOctokit([]), log: makeLog(), findReviewerProcess: noReviewerProcessFound,
    findPostedReview: async () => { throw new Error('refused pair must never settle a review'); },
  };
  await reconcileReviewerSessions({ ...options, now: new Date(Date.parse(STARTED_AT) + 30_000) });
  assert.equal(readRow(db).review_status, 'reviewing');
  await reconcileReviewerSessions({ ...options, now: new Date(FAILURE_AT) });
  assert.equal(readRow(db).review_status, 'failed-orphan');
  assert.match(readRow(db).failure_message, /family could not be verified as eligible/);
});

test('claimed rows with null pgid adopt a matching process found by session uuid', async () => {
  const db = setupDb();
  seedReviewing(db, {
    pgid: null,
    lastAttemptedAt: '2026-05-11T05:19:00.000Z',
    startedAt: null,
    reviewerTimeoutMs: 20 * 60 * 1000,
  });
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    findReviewerProcess: () => ({
      found: true,
      pid: 9101,
      pgid: 9101,
      command: 'node reviewer.mjs --reviewer-session-uuid session-70',
    }),
    probeSession: () => ({ alive: true, matched: true }),
    fetchHeadSha: async () => HEAD_SHA,
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'reviewing');
  assert.equal(row.reviewer_pgid, 9101);
  assert.equal(row.reviewer_started_at, '2026-05-11T05:19:00.000Z');
  assert.equal(row.reviewer_lease_expires_at, '2026-05-11T05:39:00.000Z');
  assert.match(log.lines.join('\n'), /reviewer_reattach_adopted_process_scan/);
  assert.match(log.lines.join('\n'), /reviewer_reattach_alive/);
});

test('process scan skips incidental session uuid mentions before adopting reviewer processes', () => {
  const result = findReviewerProcessBySessionUuid('session-70', {
    execFileSyncImpl: () => [
      '  8101  8101 zsh -lc rg session-70 src/reviewer-reattach.mjs',
      '  8102  8102 node --test test/watcher-reattach.test.mjs session-70',
      '  9101  9101 node src/reviewer.mjs --reviewer-session-uuid session-70',
    ].join('\n'),
  });

  assert.deepEqual(result, {
    found: true,
    pid: 9101,
    pgid: 9101,
    command: 'node src/reviewer.mjs --reviewer-session-uuid session-70',
  });

  assert.deepEqual(
    findReviewerProcessBySessionUuid('session-70', {
      execFileSyncImpl: () => [
        '  8101  8101 zsh -lc rg session-70 reviewer-runtime',
        '  8102  8102 node --test test/watcher-reattach.test.mjs session-70',
      ].join('\n'),
    }),
    { found: false }
  );
});

test('process scan finds a reviewer after more than one MiB of unrelated commands', () => {
  const result = findReviewerProcessBySessionUuid('session-large-list', {
    execFileSyncImpl: (_command, _args, options) => execFileSync(process.execPath, [
      '-e',
      'process.stdout.write("  8101  8101 other-process ".padEnd(1200, "x").concat("\\n").repeat(1000)); ' +
        'process.stdout.write("  9101  9101 node src/reviewer.mjs --reviewer-session-uuid session-large-list\\n");',
    ], options),
  });

  assert.equal(result.found, true, result.error);
  assert.equal(result.pgid, 9101);
});

test('process scan reports unknown when the process list cannot be read', () => {
  const result = findReviewerProcessBySessionUuid('session-read-error', {
    execFileSyncImpl: () => { throw new Error('process list unavailable'); },
  });

  assert.deepEqual(result, { found: null, error: 'process list unavailable' });
});

test('old spawned/null-pgid rows wait the full reviewer timeout before rearm', async () => {
  const db = setupDb();
  seedReviewing(db, {
    pgid: null,
    lastAttemptedAt: '2026-05-11T05:18:59.000Z',
    startedAt: null,
    reviewerTimeoutMs: 20 * 60 * 1000,
  });
  const log = makeLog();
  const settled = [];
  let headProbeCount = 0;
  let reviewProbeCount = 0;
  const rootDir = mkdtempSync(join(tmpdir(), 'reviewer-reattach-old-nullpgid-'));
  writeReviewerRunRecord(rootDir, {
    sessionUuid: 'session-70',
    subjectContext: { builderTag: 'grok' },
    runtime: 'cli-direct',
    state: 'spawned',
    pgid: null,
    spawnedAt: '2026-05-11T05:18:59.000Z',
    reattachToken: 'session-70',
  });

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    rootDir,
    now: new Date(FAILURE_AT),
    log,
    findReviewerProcess: noReviewerProcessFound,
    fetchHeadSha: async () => {
      headProbeCount += 1;
      return HEAD_SHA;
    },
    findPostedReview: async () => {
      reviewProbeCount += 1;
      return null;
    },
    onTerminalDeadSession: async (event) => settled.push(event),
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'reviewing');
  assert.equal(row.review_attempts, 2);
  assert.equal(headProbeCount, 0);
  assert.equal(reviewProbeCount, 0);
  assert.equal(settled.length, 0);
  assert.match(log.lines.join('\n'), /run_state=spawned/);
});

test('terminal/null-pgid rows rearm without waiting for full reviewer timeout', async () => {
  const db = setupDb();
  seedReviewing(db, {
    pgid: null,
    lastAttemptedAt: '2026-05-11T05:18:59.000Z',
    startedAt: null,
    reviewerTimeoutMs: 20 * 60 * 1000,
  });
  const log = makeLog();
  const settled = [];
  let headProbeCount = 0;
  let reviewProbeCount = 0;
  const rootDir = mkdtempSync(join(tmpdir(), 'reviewer-reattach-terminal-nullpgid-'));
  writeReviewerRunRecord(rootDir, {
    sessionUuid: 'session-70',
    subjectContext: { builderTag: 'grok' },
    runtime: 'cli-direct',
    state: 'cancelled',
    pgid: null,
    spawnedAt: '2026-05-11T05:18:59.000Z',
    reattachToken: 'session-70',
  });

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    rootDir,
    now: new Date(FAILURE_AT),
    log,
    findReviewerProcess: noReviewerProcessFound,
    fetchHeadSha: async () => {
      headProbeCount += 1;
      return HEAD_SHA;
    },
    findPostedReview: async () => {
      reviewProbeCount += 1;
      return null;
    },
    onTerminalDeadSession: async (event) => settled.push(event),
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'pending');
  assert.equal(row.review_attempts, 3);
  assert.equal(headProbeCount, 1);
  assert.equal(reviewProbeCount, 1);
  assert.match(row.failure_message, /no live reviewer process group was found/);
  assert.deepEqual(
    settled.map(({ state, reason }) => ({ state, reason })),
    [{ state: 'cancelled', reason: 'missing-pgid-no-live-reviewer' }]
  );
  assert.match(log.lines.join('\n'), /reviewer_reattach_null_pgid_requeued/);
});

test('launching/null-pgid rows wait full reviewer timeout before rearm', async () => {
  const db = setupDb();
  seedReviewing(db, {
    pgid: null,
    lastAttemptedAt: '2026-05-11T05:18:59.000Z',
    startedAt: null,
    reviewerTimeoutMs: 20 * 60 * 1000,
  });
  const log = makeLog();
  const settled = [];
  let headProbeCount = 0;
  let reviewProbeCount = 0;
  const rootDir = mkdtempSync(join(tmpdir(), 'reviewer-reattach-launching-nullpgid-'));
  writeReviewerRunRecord(rootDir, {
    sessionUuid: 'session-70',
    subjectContext: { builderTag: 'grok' },
    runtime: 'cli-direct',
    state: 'launching',
    pgid: null,
    spawnedAt: '2026-05-11T05:18:59.000Z',
    reattachToken: 'session-70',
  });

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    rootDir,
    now: new Date(FAILURE_AT),
    log,
    findReviewerProcess: noReviewerProcessFound,
    fetchHeadSha: async () => {
      headProbeCount += 1;
      return HEAD_SHA;
    },
    findPostedReview: async () => {
      reviewProbeCount += 1;
      return null;
    },
    onTerminalDeadSession: async (event) => settled.push(event),
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'reviewing');
  assert.equal(row.review_attempts, 2);
  assert.equal(row.failure_message, null);
  assert.equal(headProbeCount, 0, 'ambiguous launches must not probe GitHub before the full reviewer timeout');
  assert.equal(reviewProbeCount, 0, 'ambiguous launches must not probe reviews before the full reviewer timeout');
  assert.equal(settled.length, 0);
  assert.match(log.lines.join('\n'), /reviewer_reattach_null_pgid_guard_active/);
  assert.match(log.lines.join('\n'), /run_state=launching/);
});

test('claimed rows with null pgid reconcile to an already posted current-head review', async () => {
  const db = setupDb();
  seedReviewing(db, { pgid: null, startedAt: null });
  const log = makeLog();
  const settled = [];

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    findReviewerProcess: noReviewerProcessFound,
    fetchHeadSha: async () => HEAD_SHA,
    findPostedReview: async () => ({
      user: { login: 'codex-reviewer-lacey' },
      submitted_at: '2026-05-11T05:13:09.000Z',
      commit_id: HEAD_SHA,
    }),
    onTerminalDeadSession: async (event) => settled.push(event),
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'posted');
  assert.equal(row.posted_at, '2026-05-11T05:13:09.000Z');
  assert.deepEqual(
    settled.map(({ state, reason }) => ({ state, reason })),
    [{ state: 'completed', reason: 'posted-review-recovered-null-pgid' }]
  );
  assert.match(log.lines.join('\n'), /reviewer_reattach_null_pgid_recovered/);
});

test('claimed rows with null pgid retry later when GitHub review probe fails transiently', async () => {
  const db = setupDb();
  seedReviewing(db, { pgid: null, startedAt: null });
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    findReviewerProcess: noReviewerProcessFound,
    fetchHeadSha: async () => HEAD_SHA,
    findPostedReview: async () => {
      const err = new Error('reviews unavailable');
      err.status = 503;
      throw err;
    },
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'reviewing');
  assert.equal(row.review_attempts, 2, 'transient probe failures must not burn an attempt');
  assert.equal(row.failure_message, null);
  assert.match(log.lines.join('\n'), /reviewer_reattach_null_pgid_review_probe_transient/);
});

for (const scenario of ['success', 'broker failure', 'unexpected error', 'broker disabled']) {
  test(`startup reattachment handles ${scenario} with production refresh defaults`, async () => {
    _resetReviewerTokenRefreshClockForTest();
    // The runner strips organization/repository inputs from each private config.
    // Restore a realistic home owner for default-repository resolution.
    const configPath = new URL('../config.json', import.meta.url);
    const savedConfig = readFileSync(configPath, 'utf8');
    writeFileSync(configPath, JSON.stringify({ ...JSON.parse(savedConfig), org: REPO.split('/')[0] }));
    const db = setupDb();
    const repo = 'other-org/startup-review-fixture';
    const lease = '2026-05-11T05:40:00.000Z';
    seedReviewing(db, { pgid: null, startedAt: null });
    seedReviewing(db, { repo, pgid: null, startedAt: null, reviewerLeaseExpiresAt: lease });
    const env = {
      WATCHER_GH_AUTH_VIA_BROKER: scenario === 'broker disabled' ? 'false' : 'true',
      GITHUB_TOKEN: `fixture-unregistered-shell-seed-${scenario}`,
      GHA_ADAPTER_BIN: fixtureAdapterBin,
    };
    let brokerUnavailable = scenario === 'broker failure';
    let clock = Date.now();
    const brokerCalls = [];
    const execFileImpl = tokenFixture(({ role, repo: targetRepo, force }) => {
      brokerCalls.push(targetRepo);
      assert.equal(role, 'merge-agent');
      assert.equal(force, false, 'startup uses the ordinary refresh schedule');
      if (brokerUnavailable) {
        throw Object.assign(new Error('fixture broker unavailable'), { code: 75 });
      }
      return {
        provider: 'github-app-merge-agent',
        access_token: `fixture-startup-token-for-${targetRepo}`,
        metadata: { credential_source: 'github_app_installation', owner: targetRepo.split('/')[0],
          app_id: 123, installation_id: 456 },
      };
    });
    const tokens = createGithubOwnerTokenSelector({
      readHomeOwner: () => REPO.split('/')[0],
      mint: options => fetchReviewerTokenFromBroker({ ...options, execFileImpl }),
    });
    const requests = [];
    let refreshSettled = false;
    const octokit = createWatcherOctokit({
      authProvider: target => tokens.select({ token: env.GITHUB_TOKEN, env, target }),
      octokitFactory: options => new Octokit({ ...options, request: { fetch: async url => {
        assert.equal(refreshSettled, true, 'startup must await refresh before any GitHub probe');
        const { pathname } = new URL(url);
        requests.push(pathname);
        return Response.json(pathname.endsWith('/reviews') ? [] : { head: { sha: HEAD_SHA } });
      } } }),
    });
    const log = makeLog();
    const options = {
      db, rootDir: roots.get(db), env, log, now: new Date(FAILURE_AT),
      findReviewerProcess: noReviewerProcessFound,
      refreshGithubTokenImpl: async defaults => {
        assert.equal(defaults.repo, undefined, 'resolve the production default service repository');
        assert.equal(defaults.force, undefined, 'do not force a startup refresh');
        try {
          if (scenario === 'unexpected error') throw new Error('unexpected startup refresh failure');
          return await refreshWatcherGithubToken({ ...defaults, execFileImpl, now: clock });
        } finally {
          refreshSettled = true;
        }
      },
    };

    try {
      await reconcileOrphanedReviewing(octokit, options);
      assert.equal(readRow(db).review_status, 'pending', 'same-owner recovery must continue');
      assert.equal(requests.filter(path => path.startsWith(`/repos/${REPO}/`)).length, 2);
      const row = readRow(db, repo);
      if (scenario === 'success') {
        assert.equal(row.review_status, 'pending', log.lines.join('\n'));
        assert.deepEqual(brokerCalls, [REPO, repo]);
        assert.equal(requests.length, 4);
      } else if (scenario === 'broker disabled') {
        assert.equal(row.review_status, 'failed-orphan', 'environment-token behavior is unchanged');
        assert.deepEqual(brokerCalls, []);
      } else {
        assert.equal(row.review_status, 'reviewing', log.lines.join('\n'));
        assert.equal(row.review_attempts, 2);
        assert.equal(row.reviewer_lease_expires_at, lease);
        assert.equal(row.failure_message, null);
        assert.equal(requests.length, 2, 'unproven cross-owner credentials must not be probed');
        assert.match(log.lines.join('\n'), /reviewer_reattach_startup_auth_deferred/);
      }
      if (scenario === 'broker failure') {
        const { refreshGithubTokenImpl, ...tickOptions } = options;
        async function tick() {
          await refreshGithubTokenImpl({ env, log });
          await reconcileReviewerSessions({
            ...tickOptions,
            octokit,
            shouldReconcileRow: (row, now) => shouldReconcileReviewerSession(row, now, { env }),
          });
        }
        // The first poll runs inside the broker's retry window.
        await tick();
        assert.deepEqual(brokerCalls, [REPO]);
        assert.equal(requests.length, 2);
        const deferred = readRow(db, repo);
        assert.equal(deferred.review_status, 'reviewing');
        assert.equal(deferred.review_attempts, 2);
        assert.equal(deferred.reviewer_lease_expires_at, lease);
        brokerUnavailable = false;
        clock += 60_001;
        await tick();
        assert.deepEqual(brokerCalls, [REPO, REPO, repo]);
        assert.equal(readRow(db, repo).review_status, 'pending');
      }
    } finally {
      writeFileSync(configPath, savedConfig);
      _resetReviewerTokenRefreshClockForTest();
    }
  });
}

for (const scenario of ['shell seed only', 'owner installation', 'owner route refused']) {
  test(`null-PGID reattachment with ${scenario} uses the watcher repository route`, async () => {
    const db = setupDb();
    const repo = 'other-org/review-fixture';
    const lease = '2026-05-11T05:40:00.000Z';
    seedReviewing(db, { repo, pgid: null, startedAt: null, reviewerLeaseExpiresAt: lease });
    const env = { WATCHER_GH_AUTH_VIA_BROKER: 'true', GITHUB_TOKEN: 'fixture-shell-seed', GHA_ADAPTER_BIN: fixtureAdapterBin };
    const brokerCalls = [];
    const execFileImpl = tokenFixture(({ role, repo: targetRepo }) => {
      brokerCalls.push([role, targetRepo]);
      if (targetRepo === repo && scenario === 'owner route refused') {
        throw Object.assign(new Error('fixture adapter refusal'), {
          code: 1, stdout: '{"code":"github-app-owner-not-configured"}',
        });
      }
      return {
        provider: 'github-app-merge-agent',
        access_token: `fixture-token-for-${targetRepo}`,
        metadata: { credential_source: 'github_app_installation', owner: targetRepo.split('/')[0],
          app_id: 123, installation_id: targetRepo === repo ? 789 : 456 },
      };
    });
    const tokens = createGithubOwnerTokenSelector({
      readHomeOwner: () => REPO.split('/')[0],
      mint: options => fetchReviewerTokenFromBroker({ ...options, execFileImpl }),
    });
    if (scenario !== 'shell seed only') {
      const refresh = await refreshWatcherGithubToken({
        env, repo: REPO, execFileImpl, force: true, log: makeLog(),
      });
      assert.equal(refresh.refreshed, true);
    }
    const requests = [];
    const authFailures = [];
    const octokit = createWatcherOctokit({
      authProvider: async target => {
        try {
          return await tokens.select({ token: env.GITHUB_TOKEN, env, target });
        } catch (err) {
          authFailures.push(err);
          throw err;
        }
      },
      octokitFactory: options => new Octokit({ ...options, request: { fetch: async (url, options) => {
        const { pathname } = new URL(url);
        requests.push(pathname);
        assert.equal(options.headers.authorization, `token fixture-token-for-${repo}`);
        return Response.json(pathname.endsWith('/reviews') ? [] : { head: { sha: HEAD_SHA } });
      } } }),
    });

    await reconcileReviewerSessions({
      db, octokit, now: new Date(FAILURE_AT), log: makeLog(), findReviewerProcess: noReviewerProcessFound,
    });

    const row = readRow(db, repo);
    if (scenario === 'owner installation') {
      assert.deepEqual(requests, [`/repos/${repo}/pulls/${PR}`, `/repos/${repo}/pulls/${PR}/reviews`]);
      assert.equal(row.review_status, 'pending');
      assert.equal(row.reviewer_lease_expires_at, null);
      assert.deepEqual(authFailures, []);
    } else {
      assert.deepEqual(requests, []);
      assert.equal(row.review_status, 'failed-orphan');
      assert.equal(row.reviewer_lease_expires_at, lease);
      assert.equal(authFailures.length, 1);
      assert.equal(authFailures[0].code, 'github-owner-token-unavailable');
      if (scenario === 'owner route refused') {
        assert.equal(authFailures[0].cause?.message, 'github-app-owner-not-configured (exit=1)');
        assert.equal(authFailures[0].cause?.transient, false);
      } else {
        assert.equal(authFailures[0].cause, undefined);
      }
    }
    assert.deepEqual(brokerCalls, scenario === 'shell seed only' ? [] : [
      ['merge-agent', REPO], ['merge-agent', repo],
    ]);
  });
}

test('claimed rows with null pgid stay sticky when GitHub review probe fails non-transiently', async () => {
  const db = setupDb();
  seedReviewing(db, { pgid: null, startedAt: null });
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    findReviewerProcess: noReviewerProcessFound,
    fetchHeadSha: async () => HEAD_SHA,
    findPostedReview: async () => {
      throw new Error('bad credentials');
    },
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'failed-orphan');
  assert.equal(row.review_attempts, 3);
  assert.match(row.failure_message, /Review probe failed before safe auto-rearm: bad credentials/);
  assert.match(row.failure_message, new RegExp(NULL_PGID_FAILURE_MESSAGE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(log.lines.join('\n'), /reviewer_reattach_missing_pgid_probe_failed/);
});

test('claimed rows with null pgid do not synthesize now as the review lookup start time', async () => {
  const db = setupDb();
  seedReviewing(db, { pgid: null, startedAt: null, lastAttemptedAt: null });
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([
      {
        user: { login: 'codex-reviewer-lacey' },
        submitted_at: '2026-05-11T05:13:09.000Z',
        commit_id: HEAD_SHA,
      },
    ]),
    now: new Date(FAILURE_AT),
    log,
    findReviewerProcess: noReviewerProcessFound,
    fetchHeadSha: async () => HEAD_SHA,
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'posted');
  assert.equal(row.posted_at, '2026-05-11T05:13:09.000Z');
  assert.match(log.lines.join('\n'), /reviewer_reattach_null_pgid_recovered/);
});

test('claimed rows with null pgid do not use last_attempted_at as a synthetic review lower bound', async () => {
  const db = setupDb();
  seedReviewing(db, {
    pgid: null,
    startedAt: null,
    lastAttemptedAt: '2026-05-11T05:14:00.000Z',
  });
  const log = makeLog();
  const probedRows = [];

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    findReviewerProcess: noReviewerProcessFound,
    fetchHeadSha: async () => HEAD_SHA,
    findPostedReview: async (probeRow) => {
      probedRows.push(probeRow);
      return {
        user: { login: 'codex-reviewer-lacey' },
        submitted_at: '2026-05-11T05:13:09.000Z',
        commit_id: HEAD_SHA,
      };
    },
  });

  assert.equal(probedRows.length, 1);
  assert.equal(probedRows[0].reviewer_started_at, null);
  const row = readRow(db);
  assert.equal(row.review_status, 'posted');
  assert.equal(row.posted_at, '2026-05-11T05:13:09.000Z');
  assert.match(log.lines.join('\n'), /reviewer_reattach_null_pgid_recovered/);
});

test('alive pgid that does not match the reviewer session becomes sticky failed-orphan', async () => {
  const db = setupDb();
  seedReviewing(db);
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    probeSession: () => ({ alive: true, matched: false }),
    fetchHeadSha: async () => HEAD_SHA,
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'failed-orphan');
  assert.equal(row.review_attempts, 3);
  assert.match(row.failure_message, /does not match the recorded reviewer session/);
  assert.match(log.lines.join('\n'), /reviewer_reattach_identity_mismatch/);
});

test('unknown reviewer values become sticky failed-orphan', async () => {
  const db = setupDb();
  seedReviewing(db, { reviewer: 'claude-code' });
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'failed-orphan');
  assert.equal(row.review_attempts, 3);
  assert.match(row.failure_message, /unknown reviewer value/);
  assert.match(log.lines.join('\n'), /reviewer_reattach_unknown_reviewer/);
});

test('corrupt reviewer_started_at becomes sticky failed-orphan', async () => {
  const db = setupDb();
  seedReviewing(db, { startedAt: 'not-a-date' });
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'failed-orphan');
  assert.equal(row.review_attempts, 3);
  assert.match(row.failure_message, /metadata is corrupt/);
  assert.match(log.lines.join('\n'), /reviewer_reattach_corrupt_started_at/);
});

test('fetchHeadSha transient failures stay reviewing for retry', async () => {
  const db = setupDb();
  seedReviewing(db);
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    fetchHeadSha: async () => {
      const err = new Error('read ECONNRESET');
      err.code = 'ECONNRESET';
      throw err;
    },
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'reviewing');
  assert.equal(row.review_attempts, 2, 'transient probe failures must not burn an attempt');
  assert.equal(row.failure_message, null);
  assert.match(log.lines.join('\n'), /reviewer_reattach_head_probe_transient/);
});

test('fetchHeadSha non-transient failures become sticky failed-orphan', async () => {
  const db = setupDb();
  seedReviewing(db);
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    fetchHeadSha: async () => {
      throw new Error('bad credentials');
    },
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'failed-orphan');
  assert.equal(row.review_attempts, 3);
  assert.match(row.failure_message, /head probe failed: bad credentials/);
  assert.match(log.lines.join('\n'), /reviewer_reattach_probe_failed/);
});

test('findPostedReview transient failures stay reviewing for retry', async () => {
  const db = setupDb();
  seedReviewing(db);
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    fetchHeadSha: async () => HEAD_SHA,
    findPostedReview: async () => {
      const err = new Error('secondary rate limit');
      err.status = 429;
      throw err;
    },
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'reviewing');
  assert.equal(row.review_attempts, 2, 'transient probe failures must not burn an attempt');
  assert.equal(row.failure_message, null);
  assert.match(log.lines.join('\n'), /reviewer_reattach_review_probe_transient/);
});

test('findPostedReview non-transient failures become sticky failed-orphan', async () => {
  const db = setupDb();
  seedReviewing(db);
  const log = makeLog();

  await reconcileReviewerSessions({
    db,
    octokit: makeOctokit([]),
    now: new Date(FAILURE_AT),
    log,
    fetchHeadSha: async () => HEAD_SHA,
    findPostedReview: async () => {
      throw new Error('bad credentials');
    },
  });

  const row = readRow(db);
  assert.equal(row.review_status, 'failed-orphan');
  assert.equal(row.review_attempts, 3);
  assert.match(row.failure_message, /review probe failed: bad credentials/);
  assert.match(log.lines.join('\n'), /reviewer_reattach_probe_failed/);
});
