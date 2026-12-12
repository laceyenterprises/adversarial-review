import { recoverWithheldFinalRoundHead } from '../src/comment-only-final-round.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ensureRepositoryIdentitySchema } from '../src/repository-identity.mjs';
import {
  ensureReviewStateSchema,
  fetchLivePRLifecycle,
  openReviewStateDb,
  persistPRStateToMirror,
  REVIEW_STATE_SCHEMA_VERSION,
  requestReviewRereview,
} from '../src/review-state.mjs';
import { REREVIEW_CI_BLOCKED_STATUS } from '../src/review-statuses.mjs';
import { pickAdversarialGateStatus } from '../src/adversarial-gate-status.mjs';

function insertReviewRow(rootDir, overrides = {}) {
  const db = openReviewStateDb(rootDir);
  try {
    ensureReviewStateSchema(db);
    db.prepare(
      `INSERT INTO reviewed_prs (
         repo, pr_number, reviewed_at, reviewer, pr_state, linear_ticket,
         review_status, review_attempts, last_attempted_at, posted_at, failed_at,
         failure_message, reviewer_session_uuid, reviewer_pgid, reviewer_started_at,
         reviewer_head_sha, reviewer_timeout_ms, reviewer_lease_expires_at,
         quota_reset_at_utc, revision_ref
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      overrides.repo || 'laceyenterprises/adversarial-review',
      overrides.prNumber || 10,
      overrides.reviewedAt || '2026-04-24T12:00:00.000Z',
      overrides.reviewer || 'claude',
      overrides.prState || 'open',
      overrides.linearTicket || 'FIXTURE-210',
      overrides.reviewStatus || 'posted',
      overrides.reviewAttempts ?? 1,
      overrides.lastAttemptedAt ?? '2026-04-24T12:05:00.000Z',
      overrides.postedAt ?? '2026-04-24T12:06:00.000Z',
      overrides.failedAt ?? null,
      overrides.failureMessage ?? null,
      overrides.reviewerSessionUuid ?? null,
      overrides.reviewerPgid ?? null,
      overrides.reviewerStartedAt ?? null,
      overrides.reviewerHeadSha ?? null,
      overrides.reviewerTimeoutMs ?? null,
      overrides.reviewerLeaseExpiresAt ?? null,
      overrides.quotaResetAtUtc ?? null,
      overrides.revisionRef ?? null
    );
  } finally {
    db.close();
  }
}

function tableInfoByName(db, tableName) {
  return Object.fromEntries(
    db.prepare(`PRAGMA table_info(${tableName})`).all().map((column) => [column.name, column])
  );
}

for (const owner of ['remediator', 'hammer']) test(`rescue projects the exact-head rebase state for the ${owner}`, t => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'review-state-rebase-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const repo = 'example/project', prNumber = 12, head = 'a'.repeat(40), movedHead = 'b'.repeat(40);
  insertReviewRow(rootDir, { repo, prNumber, reviewStatus: REREVIEW_CI_BLOCKED_STATUS,
    reviewerHeadSha: head, revisionRef: head, failureMessage: `[head-conflicting] ${owner}` });
  const request = { rootDir, repo, prNumber };
  const waiting = requestReviewRereview({ ...request, targetRevisionRef: head });
  assert.equal(waiting.triggered, false);
  assert.equal(waiting.reason, 'head-conflicting');
  assert.equal(waiting.rebaseOwner, owner);
  const gate = pickAdversarialGateStatus({ reviewRow: waiting.reviewRow, headSha: head });
  assert.equal(gate.rebaseOwner, owner);
  assert.equal(gate.reason, owner === 'hammer' ? 'budget-exhausted-closure' : 'rereview-ci-blocked');
  assert.match(gate.description, new RegExp(`needs a rebase.*${owner}`));
  assert.equal(pickAdversarialGateStatus({ reviewRow: waiting.reviewRow, headSha: movedHead }).rebaseOwner, undefined);
  const resumed = requestReviewRereview(owner === 'hammer' ? { ...request, targetRevisionRef: movedHead }
    : { ...request, targetRevisionRef: head, conflictResolved: true });
  assert.equal(resumed.triggered, true);
  assert.equal(resumed.reviewRow.failure_message, null);
});

function indexNames(db, tableName) {
  return db.prepare(`PRAGMA index_list(${tableName})`).all().map((row) => row.name);
}

test('fresh review-state bootstrap rolls back and can retry on the same handle', t => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'review-state-bootstrap-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const db = openReviewStateDb(rootDir);
  try {
    const exec = db.exec;
    db.exec = function (sql) {
      if (sql.includes('CREATE TABLE IF NOT EXISTS ham_finding_disputes')) {
        throw new Error('synthetic bootstrap failure after repository identity setup');
      }
      return exec.call(this, sql);
    };
    assert.throws(() => ensureReviewStateSchema(db), /synthetic bootstrap failure/);
    assert.deepEqual(db.prepare('SELECT name FROM main.sqlite_schema').all(), []);
    assert.equal(db.pragma('user_version', { simple: true }), 0);

    db.exec = exec;
    ensureReviewStateSchema(db);
    assert.equal(db.pragma('user_version', { simple: true }), REVIEW_STATE_SCHEMA_VERSION);
    assert.equal(db.prepare('SELECT count(*) AS n FROM repository_identities').get().n, 0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM reviewed_prs').get().n, 0);
    assert.ok(db.prepare('SELECT 1 FROM schema_migrations LIMIT 1').get());

    db.exec = () => assert.fail('committed identity schema should be memoized');
    db.transaction(() => ensureRepositoryIdentitySchema(db))();
  } finally {
    db.close();
  }
});

for (const complete of [true, false]) {
  test(`fresh bootstrap rechecks a ${complete ? 'complete' : 'partial'} schema under the writer lock`, t => {
    const rootDir = mkdtempSync(path.join(tmpdir(), 'review-state-racing-bootstrap-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const writer = openReviewStateDb(rootDir);
    const contender = openReviewStateDb(rootDir);
    try {
      writer.exec('BEGIN IMMEDIATE');
      if (complete) ensureReviewStateSchema(writer);
      else ensureRepositoryIdentitySchema(writer);

      const transaction = contender.transaction;
      contender.transaction = function (callback) {
        // Let the contender see the empty committed schema, then commit the
        // writer just before the contender actually takes the SQLite lock.
        this.transaction = transaction;
        const bootstrap = transaction.call(this, callback);
        return {
          immediate() {
            writer.exec('COMMIT');
            return bootstrap.immediate();
          },
        };
      };
      const exec = contender.exec;
      let schemaExecs = 0;
      contender.exec = function (sql) {
        assert.ok(this.inTransaction, 'the contender must not run autocommit DDL');
        schemaExecs++;
        return exec.call(this, sql);
      };

      ensureReviewStateSchema(contender);
      assert.equal(writer.inTransaction, false);
      assert.equal(schemaExecs === 0, complete);
      assert.equal(contender.pragma('user_version', { simple: true }), REVIEW_STATE_SCHEMA_VERSION);
      assert.ok(contender.prepare('SELECT 1 FROM schema_migrations LIMIT 1').get());
      const bootstrapExecs = schemaExecs;
      contender.transaction(() => ensureRepositoryIdentitySchema(contender))();
      assert.equal(schemaExecs, bootstrapExecs, 'committed identity schema should be memoized');
    } finally {
      contender.close();
      writer.close();
    }
  });
}

test('openReviewStateDb applies a busy timeout and shared schema adds reviewer handle columns', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const db = openReviewStateDb(rootDir);

  try {
    ensureReviewStateSchema(db);
    assert.equal(db.pragma('busy_timeout', { simple: true }), 100);

    const columns = db.prepare('PRAGMA table_info(reviewed_prs)').all().map((column) => column.name);
    assert.ok(columns.includes('rereview_requested_at'));
    assert.ok(columns.includes('rereview_reason'));
    assert.ok(columns.includes('head_wait_started_at'));
    assert.ok(columns.includes('reviewer_session_uuid'));
    assert.ok(columns.includes('reviewer_pgid'));
    assert.ok(columns.includes('reviewer_started_at'));
    assert.ok(columns.includes('reviewer_head_sha'));
    assert.ok(columns.includes('reviewer_timeout_ms'));
    assert.ok(columns.includes('reviewer_lease_expires_at'));
    assert.ok(columns.includes('domain_id'));
    assert.ok(columns.includes('subject_external_id'));
    assert.ok(columns.includes('revision_ref'));
    const passColumns = db.prepare('PRAGMA table_info(reviewer_passes)').all().map((column) => column.name);
    assert.ok(passColumns.includes('ended_at'));
    assert.ok(passColumns.includes('reviewer_model'));
    assert.ok(passColumns.includes('reasoning_effort'));
    assert.ok(passColumns.includes('verdict'));
    assert.ok(passColumns.includes('body_md'));
    assert.ok(passColumns.includes('gh_comment_id'));
    assert.ok(passColumns.includes('body_captured_at'));
    assert.ok(passColumns.includes('head_sha'));
    const closeoutColumns = tableInfoByName(db, 'pr_merge_closeouts');
    assert.equal(closeoutColumns.repo.type, 'TEXT');
    assert.equal(closeoutColumns.repo.pk, 1);
    assert.equal(closeoutColumns.pr_number.type, 'INTEGER');
    assert.equal(closeoutColumns.pr_number.pk, 2);
    assert.equal(closeoutColumns.created_at.type, 'TEXT');
    assert.equal(closeoutColumns.created_at.notnull, 1);
    assert.equal(closeoutColumns.closeout_body_md.type, 'TEXT');
    assert.equal(closeoutColumns.closeout_authors_json.type, 'TEXT');
    assert.equal(closeoutColumns.closeout_posted_at.type, 'TEXT');
    assert.equal(closeoutColumns.body_captured_at.type, 'TEXT');
    assert.equal(closeoutColumns.scrape_last_checked_at.type, 'TEXT');
    assert.equal(closeoutColumns.empty_confirmed_at.type, 'TEXT');
    assert.equal(closeoutColumns.merged_at.type, 'TEXT');
    assert.equal(closeoutColumns.gh_artifact_refs.type, 'TEXT');
    assert.ok(indexNames(db, 'reviewer_passes').includes('idx_reviewer_passes_gh_comment_id'));
    assert.ok(indexNames(db, 'reviewer_passes').includes('idx_reviewer_passes_head'));
    assert.ok(indexNames(db, 'reviewer_passes').includes('idx_reviewer_passes_posted_review_freshness'));
    assert.ok(indexNames(db, 'pr_merge_closeouts').includes('idx_pr_merge_closeouts_scrape_pending'));
    assert.ok(indexNames(db, 'pr_merge_closeouts').includes('idx_pr_merge_closeouts_merged_at'));
    const migration = db.prepare('SELECT id FROM schema_migrations WHERE id = ?').get('20260518_reviewer_passes.sql');
    assert.equal(migration.id, '20260518_reviewer_passes.sql');
    const bodyCaptureMigration = db.prepare('SELECT id FROM schema_migrations WHERE id = ?').get(
      '20260529_reviewer_passes_body_capture_and_closeouts.sql'
    );
    assert.equal(bodyCaptureMigration.id, '20260529_reviewer_passes_body_capture_and_closeouts.sql');
    assert.equal(db.pragma('user_version', { simple: true }), REVIEW_STATE_SCHEMA_VERSION);
  } finally {
    db.close();
  }
});

test('head wait schema upgrades existing rows without rewriting discovery history', (t) => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  insertReviewRow(rootDir, { reviewStatus: 'pending', revisionRef: 'old-head' });
  const db = openReviewStateDb(rootDir);
  try {
    db.exec('ALTER TABLE reviewed_prs DROP COLUMN head_wait_started_at');
    ensureReviewStateSchema(db);
    ensureReviewStateSchema(db);
    const row = db.prepare('SELECT reviewed_at, head_wait_started_at FROM reviewed_prs').get();
    assert.equal(row.reviewed_at, '2026-04-24T12:00:00.000Z');
    assert.equal(row.head_wait_started_at, null);
  } finally { db.close(); }
});

test('review-state migrations upgrade old reviewer_passes schema idempotently', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const db = openReviewStateDb(rootDir);

  try {
    db.exec(`
      CREATE TABLE reviewer_passes (
        pass_id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo TEXT NOT NULL,
        pr_number INTEGER NOT NULL,
        attempt_number INTEGER NOT NULL,
        reviewer_class TEXT NOT NULL,
        pass_kind TEXT NOT NULL,
        started_at TEXT NOT NULL,
        status TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        UNIQUE(repo, pr_number, attempt_number, pass_kind)
      );
    `);

    ensureReviewStateSchema(db);
    ensureReviewStateSchema(db);

    const migrationRows = db.prepare(
      'SELECT id FROM schema_migrations WHERE id = ?'
    ).all('20260529_reviewer_passes_body_capture_and_closeouts.sql');
    assert.equal(migrationRows.length, 1);

    const passColumns = tableInfoByName(db, 'reviewer_passes');
    assert.equal(passColumns.ended_at.type, 'TEXT');
    assert.equal(passColumns.verdict.type, 'TEXT');
    assert.equal(passColumns.body_md.type, 'TEXT');
    assert.equal(passColumns.gh_comment_id.type, 'TEXT');
    assert.equal(passColumns.body_captured_at.type, 'TEXT');
    assert.equal(passColumns.head_sha.type, 'TEXT');
    assert.ok(indexNames(db, 'reviewer_passes').includes('idx_reviewer_passes_head'));
    assert.ok(indexNames(db, 'reviewer_passes').includes('idx_reviewer_passes_posted_review_freshness'));
    assert.ok(tableInfoByName(db, 'pr_merge_closeouts').repo);
  } finally {
    db.close();
  }
});

test('review-state migrations tolerate partial reviewer_pass body columns without migration stamp', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const db = openReviewStateDb(rootDir);

  try {
    db.exec(`
      CREATE TABLE reviewer_passes (
        pass_id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo TEXT NOT NULL,
        pr_number INTEGER NOT NULL,
        attempt_number INTEGER NOT NULL,
        reviewer_class TEXT NOT NULL,
        pass_kind TEXT NOT NULL,
        started_at TEXT NOT NULL,
        status TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        verdict TEXT,
        body_md TEXT,
        UNIQUE(repo, pr_number, attempt_number, pass_kind)
      );
    `);

    ensureReviewStateSchema(db);
    ensureReviewStateSchema(db);

    const migrationRows = db.prepare(
      'SELECT id FROM schema_migrations WHERE id = ?'
    ).all('20260529_reviewer_passes_body_capture_and_closeouts.sql');
    assert.equal(migrationRows.length, 1);

    const passColumns = tableInfoByName(db, 'reviewer_passes');
    assert.equal(passColumns.verdict.type, 'TEXT');
    assert.equal(passColumns.body_md.type, 'TEXT');
    assert.equal(passColumns.gh_comment_id.type, 'TEXT');
    assert.equal(passColumns.body_captured_at.type, 'TEXT');
    assert.throws(
      () => db.prepare(
        `INSERT INTO reviewer_passes (
           repo, pr_number, attempt_number, reviewer_class, pass_kind, started_at, status, metadata_json, verdict
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        'laceyenterprises/adversarial-review',
        66,
        1,
        'claude',
        'review',
        '2026-05-29T00:00:00.000Z',
        'completed',
        '{}',
        'maybe'
      ),
      /reviewer_passes verdict must be/
    );
  } finally {
    db.close();
  }
});

test('review-state migrations preserve existing reviewer_passes rows and new fields default to NULL', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const db = openReviewStateDb(rootDir);

  try {
    db.exec(`
      CREATE TABLE reviewer_passes (
        pass_id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo TEXT NOT NULL,
        pr_number INTEGER NOT NULL,
        attempt_number INTEGER NOT NULL,
        reviewer_class TEXT NOT NULL,
        pass_kind TEXT NOT NULL,
        started_at TEXT NOT NULL,
        status TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        UNIQUE(repo, pr_number, attempt_number, pass_kind)
      );
    `);
    db.prepare(
      `INSERT INTO reviewer_passes (
         repo, pr_number, attempt_number, reviewer_class, pass_kind, started_at, status, metadata_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'laceyenterprises/adversarial-review',
      77,
      1,
      'claude',
      'review',
      '2026-05-29T00:00:00.000Z',
      'completed',
      '{}'
    );

    ensureReviewStateSchema(db);

    const row = db.prepare(
      `SELECT repo, pr_number, verdict, body_md, gh_comment_id, body_captured_at
         FROM reviewer_passes
        WHERE pr_number = 77`
    ).get();
    assert.equal(row.repo, 'laceyenterprises/adversarial-review');
    assert.equal(row.pr_number, 77);
    assert.equal(row.verdict, null);
    assert.equal(row.body_md, null);
    assert.equal(row.gh_comment_id, null);
    assert.equal(row.body_captured_at, null);
  } finally {
    db.close();
  }
});

test('review-state migrations support closeout round-trips and reviewer_pass body updates', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const db = openReviewStateDb(rootDir);

  try {
    ensureReviewStateSchema(db);

    db.prepare(
      `INSERT INTO reviewer_passes (
         repo, pr_number, attempt_number, reviewer_class, reviewer_model, pass_kind, started_at, status, metadata_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'laceyenterprises/adversarial-review',
      88,
      1,
      'claude',
      'claude-sonnet',
      'review',
      '2026-05-29T00:00:00.000Z',
      'completed',
      '{}'
    );
    db.prepare(
      'UPDATE reviewer_passes SET verdict = ?, body_md = ? WHERE repo = ? AND pr_number = ? AND attempt_number = ? AND pass_kind = ?'
    ).run(
      'comment-only',
      'hello',
      'laceyenterprises/adversarial-review',
      88,
      1,
      'review'
    );

    db.prepare(
      `INSERT INTO pr_merge_closeouts (
         repo, pr_number, closeout_body_md, closeout_authors_json, closeout_posted_at, body_captured_at,
         scrape_last_checked_at, empty_confirmed_at, merged_at, gh_artifact_refs
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'laceyenterprises/adversarial-review',
      88,
      'Merged after follow-up.',
      '["alice","bob"]',
      '2026-05-29T00:05:00.000Z',
      '2026-05-29T00:06:00.000Z',
      '2026-05-29T00:07:00.000Z',
      null,
      '2026-05-29T00:04:00.000Z',
      '[{"kind":"comment","id":"IC_kwDO"}]'
    );
    db.prepare(
      `INSERT INTO pr_merge_closeouts (
         repo, pr_number, closeout_body_md, closeout_authors_json, closeout_posted_at, body_captured_at,
         scrape_last_checked_at, empty_confirmed_at, merged_at, gh_artifact_refs
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'laceyenterprises/adversarial-review',
      89,
      null,
      null,
      null,
      null,
      '2026-05-29T00:09:00.000Z',
      null,
      '2026-05-29T00:03:00.000Z',
      null
    );

    const reviewerPass = db.prepare(
      'SELECT verdict, body_md FROM reviewer_passes WHERE repo = ? AND pr_number = ?'
    ).get('laceyenterprises/adversarial-review', 88);
    assert.equal(reviewerPass.verdict, 'comment-only');
    assert.equal(reviewerPass.body_md, 'hello');

    const populated = db.prepare(
      'SELECT * FROM pr_merge_closeouts WHERE repo = ? AND pr_number = ?'
    ).get('laceyenterprises/adversarial-review', 88);
    assert.equal(populated.closeout_body_md, 'Merged after follow-up.');
    assert.equal(populated.closeout_authors_json, '["alice","bob"]');
    assert.equal(populated.closeout_posted_at, '2026-05-29T00:05:00.000Z');
    assert.equal(populated.body_captured_at, '2026-05-29T00:06:00.000Z');
    assert.equal(populated.scrape_last_checked_at, '2026-05-29T00:07:00.000Z');
    assert.equal(populated.empty_confirmed_at, null);
    assert.equal(populated.merged_at, '2026-05-29T00:04:00.000Z');
    assert.equal(populated.gh_artifact_refs, '[{"kind":"comment","id":"IC_kwDO"}]');
    assert.ok(populated.created_at);

    const sparse = db.prepare(
      'SELECT * FROM pr_merge_closeouts WHERE repo = ? AND pr_number = ?'
    ).get('laceyenterprises/adversarial-review', 89);
    assert.equal(sparse.closeout_body_md, null);
    assert.equal(sparse.closeout_authors_json, null);
    assert.equal(sparse.closeout_posted_at, null);
    assert.equal(sparse.body_captured_at, null);
    assert.equal(sparse.scrape_last_checked_at, '2026-05-29T00:09:00.000Z');
    assert.equal(sparse.empty_confirmed_at, null);
    assert.equal(sparse.merged_at, '2026-05-29T00:03:00.000Z');
    assert.equal(sparse.gh_artifact_refs, null);
  } finally {
    db.close();
  }
});

test('review-state schema rejects invalid closeout JSON, duplicate artifact ids, and unknown verdicts', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const db = openReviewStateDb(rootDir);

  try {
    ensureReviewStateSchema(db);
    db.prepare(
      `INSERT INTO reviewer_passes (
         repo, pr_number, attempt_number, reviewer_class, reviewer_model, pass_kind,
         started_at, status, metadata_json, gh_comment_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'laceyenterprises/adversarial-review',
      90,
      1,
      'claude',
      'claude-sonnet',
      'review',
      '2026-05-29T00:00:00.000Z',
      'completed',
      '{}',
      'IC_unique'
    );
    assert.throws(
      () => db.prepare(
        `INSERT INTO reviewer_passes (
           repo, pr_number, attempt_number, reviewer_class, reviewer_model, pass_kind,
           started_at, status, metadata_json, gh_comment_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        'laceyenterprises/adversarial-review',
        91,
        1,
        'claude',
        'claude-sonnet',
        'review',
        '2026-05-29T00:00:00.000Z',
        'completed',
        '{}',
        'IC_unique'
      ),
      /UNIQUE constraint failed: reviewer_passes\.gh_comment_id/
    );
    assert.throws(
      () => db.prepare(
        'UPDATE reviewer_passes SET verdict = ? WHERE repo = ? AND pr_number = ?'
      ).run('maybe', 'laceyenterprises/adversarial-review', 90),
      /reviewer_passes verdict must be|CHECK constraint failed/
    );
    db.prepare(
      'UPDATE reviewer_passes SET verdict = ? WHERE repo = ? AND pr_number = ?'
    ).run('dismissed', 'laceyenterprises/adversarial-review', 90);
    assert.throws(
      () => db.prepare(
        'INSERT INTO pr_merge_closeouts (repo, pr_number, closeout_authors_json) VALUES (?, ?, ?)'
      ).run('laceyenterprises/adversarial-review', 92, 'not-json'),
      /CHECK constraint failed/
    );
    assert.throws(
      () => db.prepare(
        'INSERT INTO pr_merge_closeouts (repo, pr_number, closeout_body_md, closeout_authors_json) VALUES (?, ?, ?, ?)'
      ).run('laceyenterprises/adversarial-review', 93, 'body', '{"oops":true}'),
      /CHECK constraint failed/
    );
    assert.throws(
      () => db.prepare(
        'INSERT INTO pr_merge_closeouts (repo, pr_number, closeout_posted_at) VALUES (?, ?, ?)'
      ).run('laceyenterprises/adversarial-review', 94, '2026-05-29T00:00:00.000Z'),
      /CHECK constraint failed/
    );
    assert.throws(
      () => db.prepare(
        'INSERT INTO pr_merge_closeouts (repo, pr_number, closeout_body_md, empty_confirmed_at) VALUES (?, ?, ?, ?)'
      ).run('laceyenterprises/adversarial-review', 95, 'body', '2026-05-29T00:00:00.000Z'),
      /CHECK constraint failed/
    );
    assert.throws(
      () => db.prepare(
        'INSERT INTO pr_merge_closeouts (repo, pr_number, closeout_authors_json) VALUES (?, ?, ?)'
      ).run('laceyenterprises/adversarial-review', 96, '["alice"]'),
      /CHECK constraint failed/
    );
  } finally {
    db.close();
  }
});

test('pr_merge_closeouts primary key rejects duplicate repo/pr_number rows', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const db = openReviewStateDb(rootDir);

  try {
    ensureReviewStateSchema(db);
    db.prepare(
      'INSERT INTO pr_merge_closeouts (repo, pr_number) VALUES (?, ?)'
    ).run('laceyenterprises/adversarial-review', 99);

    assert.throws(
      () => db.prepare('INSERT INTO pr_merge_closeouts (repo, pr_number) VALUES (?, ?)').run(
        'laceyenterprises/adversarial-review',
        99
      ),
      /UNIQUE constraint failed: pr_merge_closeouts\.repo, pr_merge_closeouts\.pr_number/
    );
  } finally {
    db.close();
  }
});

test('persistPRStateToMirror re-arms a reopened terminal failed PR for first-pass review', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  insertReviewRow(rootDir, {
    prState: 'closed',
    reviewStatus: 'failed',
    reviewAttempts: 3,
    lastAttemptedAt: '2026-07-04T15:18:00.000Z',
    postedAt: null,
    failedAt: '2026-07-04T15:19:00.000Z',
    failureMessage: '[outage-stall] first-pass watcher stopped making forward progress',
  });
  const seededDb = openReviewStateDb(rootDir);
  try {
    ensureReviewStateSchema(seededDb);
    seededDb.prepare(
      `UPDATE reviewed_prs
          SET closed_at = ?,
              rereview_requested_at = ?,
              rereview_reason = ?,
              reviewer_session_uuid = ?,
              reviewer_pgid = ?,
              reviewer_started_at = ?,
              reviewer_head_sha = ?,
              reviewer_timeout_ms = ?,
              reviewer_lease_expires_at = ?,
              quota_reset_at_utc = ?,
              infra_auto_recover_attempts = ?,
              review_population_retry_attempts = ?,
              review_population_retry_last_at = ?,
              review_population_retry_head_sha = ?
        WHERE repo = ?
          AND pr_number = ?`
    ).run(
      '2026-07-04T15:20:00.000Z',
      '2026-07-04T15:21:00.000Z',
      'stale manual request',
      'stale-session',
      12345,
      '2026-07-04T15:17:00.000Z',
      'old-head',
      600000,
      '2026-07-04T15:27:00.000Z',
      '2026-07-04T16:00:00.000Z',
      2,
      4,
      '2026-07-04T15:18:30.000Z',
      'old-head',
      'laceyenterprises/adversarial-review',
      10
    );
  } finally {
    seededDb.close();
  }

  persistPRStateToMirror(rootDir, {
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 10,
    prState: 'open',
    labels: ['reopened-after-outage'],
  });

  const db = openReviewStateDb(rootDir);
  try {
    ensureReviewStateSchema(db);
    const row = db.prepare(
      `SELECT pr_state,
              closed_at,
              merged_at,
              labels_json,
              review_status,
              review_attempts,
              last_attempted_at,
              posted_at,
              failed_at,
              failure_message,
              rereview_requested_at,
              rereview_reason,
              reviewer_session_uuid,
              reviewer_pgid,
              reviewer_started_at,
              reviewer_head_sha,
              reviewer_timeout_ms,
              reviewer_lease_expires_at,
              quota_reset_at_utc,
              infra_auto_recover_attempts,
              review_population_retry_attempts,
              review_population_retry_last_at,
              review_population_retry_head_sha
         FROM reviewed_prs
        WHERE repo = ?
          AND pr_number = ?`
    ).get('laceyenterprises/adversarial-review', 10);

    assert.equal(row.pr_state, 'open');
    assert.equal(row.closed_at, null);
    assert.equal(row.merged_at, null);
    assert.deepEqual(JSON.parse(row.labels_json), ['reopened-after-outage']);
    assert.equal(row.review_status, 'pending');
    assert.equal(row.review_attempts, 0);
    assert.equal(row.last_attempted_at, null);
    assert.equal(row.posted_at, null);
    assert.equal(row.failed_at, null);
    assert.equal(row.failure_message, null);
    assert.equal(row.rereview_requested_at, null);
    assert.equal(row.rereview_reason, null);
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

    const eligible = db.prepare(
      `SELECT COUNT(*) AS count
         FROM reviewed_prs
        WHERE repo = ?
          AND pr_number = ?
          AND pr_state = 'open'
          AND review_status = 'pending'`
    ).get('laceyenterprises/adversarial-review', 10);
    assert.equal(eligible.count, 1, 'watcher can claim the reopened PR for review');
  } finally {
    db.close();
  }
});

test('persistPRStateToMirror keeps a genuinely closed failed PR ineligible', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  insertReviewRow(rootDir, {
    prState: 'closed',
    reviewStatus: 'failed-orphan',
    reviewAttempts: 2,
    lastAttemptedAt: '2026-07-04T15:18:00.000Z',
    postedAt: null,
    failedAt: '2026-07-04T15:19:00.000Z',
    failureMessage: '[outage-stall] orphaned reviewer during watcher outage',
  });

  persistPRStateToMirror(rootDir, {
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 10,
    prState: 'closed',
    closedAt: '2026-07-04T15:20:00.000Z',
    labels: ['closed'],
  });

  const db = openReviewStateDb(rootDir);
  try {
    ensureReviewStateSchema(db);
    const row = db.prepare(
      `SELECT pr_state, closed_at, labels_json, review_status, review_attempts, failed_at, failure_message
         FROM reviewed_prs
        WHERE repo = ?
          AND pr_number = ?`
    ).get('laceyenterprises/adversarial-review', 10);
    assert.equal(row.pr_state, 'closed');
    assert.equal(row.closed_at, '2026-07-04T15:20:00.000Z');
    assert.deepEqual(JSON.parse(row.labels_json), ['closed']);
    assert.equal(row.review_status, 'failed-orphan');
    assert.equal(row.review_attempts, 2);
    assert.equal(row.failed_at, '2026-07-04T15:19:00.000Z');
    assert.equal(row.failure_message, '[outage-stall] orphaned reviewer during watcher outage');

    const eligible = db.prepare(
      `SELECT COUNT(*) AS count
         FROM reviewed_prs
        WHERE repo = ?
          AND pr_number = ?
          AND pr_state = 'open'
          AND review_status = 'pending'`
    ).get('laceyenterprises/adversarial-review', 10);
    assert.equal(eligible.count, 0, 'closed PR is not re-armed for review');
  } finally {
    db.close();
  }
});

test("requestReviewRereview refuses to reset a row in 'reviewing' state (in-flight reviewer subprocess)", () => {
  // 'reviewing' is the watcher's durable in-flight claim set BEFORE
  // spawning the reviewer subprocess. Resetting it back to 'pending'
  // while the subprocess is still running would let the next poll
  // spawn a second reviewer for the same PR and post a duplicate
  // GitHub review — the exact race the in-flight claim was added to
  // prevent. The helper must refuse this reset; recovery is via
  // reconcileOrphanedReviewing on watcher restart, not via direct
  // reset of the in-flight row.
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  insertReviewRow(rootDir, {
    reviewStatus: 'reviewing',
    postedAt: null,
    failedAt: null,
    failureMessage: null,
  });

  const result = requestReviewRereview({
    rootDir,
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 10,
    requestedAt: '2026-04-24T12:10:00.000Z',
    reason: 'manual override attempt',
  });

  assert.equal(result.triggered, false);
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'review-in-flight');

  // Confirm DB row was not flipped — the in-flight claim must persist
  // so the running reviewer subprocess's terminal transition is the
  // one that wins the row.
  const db = openReviewStateDb(rootDir);
  try {
    ensureReviewStateSchema(db);
    const row = db.prepare(
      'SELECT review_status, rereview_requested_at FROM reviewed_prs WHERE pr_number = 10'
    ).get();
    assert.equal(row.review_status, 'reviewing', 'review_status untouched');
    assert.equal(row.rereview_requested_at, null, 'rereview metadata not written');
  } finally {
    db.close();
  }
});

test('requestReviewRereview preserves attempt history and records rereview metadata separately from failures', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  insertReviewRow(rootDir);
  const seededDb = openReviewStateDb(rootDir);
  try {
    ensureReviewStateSchema(seededDb);
    seededDb.prepare(
      'UPDATE reviewed_prs SET infra_auto_recover_attempts = 3 WHERE repo = ? AND pr_number = ?'
    ).run('laceyenterprises/adversarial-review', 10);
  } finally {
    seededDb.close();
  }

  const result = requestReviewRereview({
    rootDir,
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 10,
    requestedAt: '2026-04-24T12:10:00.000Z',
    reason: 'Remediation landed and is ready for another adversarial pass.',
  });

  assert.equal(result.triggered, true);
  assert.equal(result.status, 'pending');
  assert.equal(result.reviewRow.review_status, 'pending');
  assert.equal(result.reviewRow.review_attempts, 1);
  assert.equal(result.reviewRow.last_attempted_at, '2026-04-24T12:05:00.000Z');
  assert.equal(result.reviewRow.failure_message, null);
  assert.equal(result.reviewRow.infra_auto_recover_attempts, 0);
  assert.equal(result.reviewRow.rereview_requested_at, '2026-04-24T12:10:00.000Z');
  assert.equal(result.reviewRow.rereview_reason, 'Remediation landed and is ready for another adversarial pass.');
});

test('requestReviewRereview refuses a head with a settled comment-only verdict', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const head = 'a'.repeat(40);
  insertReviewRow(rootDir, { revisionRef: head });
  const db = openReviewStateDb(rootDir);
  try {
    ensureReviewStateSchema(db);
    db.prepare(`INSERT INTO reviewer_passes (
      repo, pr_number, attempt_number, reviewer_class, reviewer_model,
      pass_kind, started_at, ended_at, status, head_sha, verdict, body_md
    ) VALUES (?, ?, 1, 'gemini', 'gemini', 'first-pass', ?, ?, 'completed', ?, 'comment-only', ?)`)
      .run('laceyenterprises/adversarial-review', 10,
        '2026-04-24T12:00:00.000Z', '2026-04-24T12:06:00.000Z', head,
        '## Blocking issues\n- None.\n## Verdict\nComment only');
  } finally {
    db.close();
  }
  const result = requestReviewRereview({
    rootDir, repo: 'laceyenterprises/adversarial-review', prNumber: 10,
    targetRevisionRef: head, reason: 'Different reviewer requested a pass.',
  });
  assert.equal(result.triggered, false);
  assert.equal(result.reason, 'comment-only-verdict-settled');
  const after = openReviewStateDb(rootDir);
  try {
    assert.equal(after.prepare('SELECT review_status FROM reviewed_prs WHERE pr_number = 10').get().review_status, 'posted');
  } finally {
    after.close();
  }
});

test('moved head after a settled comment-only review re-arms with no completed final round', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const oldHead = 'a'.repeat(40);
  const newHead = 'b'.repeat(40);
  insertReviewRow(rootDir, { revisionRef: oldHead, reviewerHeadSha: oldHead });
  const pendingDir = path.join(rootDir, 'data', 'follow-up-jobs', 'stopped');
  mkdirSync(pendingDir, { recursive: true });
  writeFileSync(path.join(pendingDir, 'laceyenterprises__adversarial-review-pr-10-stopped.json'),
    JSON.stringify({ repo: 'laceyenterprises/adversarial-review', prNumber: 10,
      revisionRef: oldHead, status: 'stopped', finalRound: 'comment-only',
      reviewBody: '## Verdict\nComment only' }));
  const result = requestReviewRereview({
    rootDir, repo: 'laceyenterprises/adversarial-review', prNumber: 10,
    targetRevisionRef: newHead, reason: 'auto-refresh: PR head moved',
  });
  assert.equal(result.triggered, true);
  assert.equal(result.reviewRow.revision_ref, newHead);
});

test('explicit operator retrigger overrides settled comment-only head', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const head = 'a'.repeat(40);
  insertReviewRow(rootDir, { revisionRef: head, reviewerHeadSha: head });
  const pendingDir = path.join(rootDir, 'data', 'follow-up-jobs', 'pending');
  mkdirSync(pendingDir, { recursive: true });
  writeFileSync(path.join(pendingDir, 'laceyenterprises__adversarial-review-pr-10-review.json'),
    JSON.stringify({ repo: 'laceyenterprises/adversarial-review', prNumber: 10,
      revisionRef: head, reviewBody: '## Verdict\nComment only' }));
  const result = requestReviewRereview({
    rootDir, repo: 'laceyenterprises/adversarial-review', prNumber: 10,
    targetRevisionRef: head, reason: 'retrigger-review: operator requested review',
  });
  assert.equal(result.triggered, true);
});

test('requestReviewRereview refuses the final-round worker head but admits later heads', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const oldHead = 'a'.repeat(40);
  const newHead = 'b'.repeat(40);
  insertReviewRow(rootDir, { revisionRef: oldHead });
  const completedDir = path.join(rootDir, 'data', 'follow-up-jobs', 'completed');
  mkdirSync(completedDir, { recursive: true });
  writeFileSync(path.join(completedDir, 'laceyenterprises__adversarial-review-pr-10-final.json'),
    JSON.stringify({ repo: 'laceyenterprises/adversarial-review', prNumber: 10,
      status: 'completed', finalRound: 'comment-only',
      completion: { workerPushedHeadSha: newHead },
      reReview: { suppressed: 'comment-only-final-round' } }));
  const result = requestReviewRereview({
    rootDir, repo: 'laceyenterprises/adversarial-review', prNumber: 10,
    targetRevisionRef: newHead, reason: 'Another model asks for a pass.',
  });
  assert.equal(result.reason, 'comment-only-final-round-completed');
  assert.equal(result.triggered, false);
  const operator = requestReviewRereview({
    rootDir, repo: 'laceyenterprises/adversarial-review', prNumber: 10,
    targetRevisionRef: newHead, reason: 'retrigger-review: operator requests another pass',
  });
  assert.equal(operator.triggered, true);
  const later = requestReviewRereview({
    rootDir, repo: 'laceyenterprises/adversarial-review', prNumber: 10,
    targetRevisionRef: 'c'.repeat(40), reason: 'New author commit needs review.',
  });
  assert.equal(later.status, 'already-pending');
  assert.equal(later.reviewRow.revision_ref, 'c'.repeat(40));
});

test('requestReviewRereview sees settled comment-only from a job before body capture', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const head = 'c'.repeat(40);
  insertReviewRow(rootDir, { revisionRef: head });
  const pendingDir = path.join(rootDir, 'data', 'follow-up-jobs', 'pending');
  mkdirSync(pendingDir, { recursive: true });
  writeFileSync(path.join(pendingDir, 'laceyenterprises__adversarial-review-pr-10-review.json'),
    JSON.stringify({ repo: 'laceyenterprises/adversarial-review', prNumber: 10,
      revisionRef: head,
      reviewBody: '## Blocking issues\n- None.\n## Non-blocking issues\n- Fix docs.\n## Verdict\nComment only' }));
  const result = requestReviewRereview({
    rootDir, repo: 'laceyenterprises/adversarial-review', prNumber: 10,
    targetRevisionRef: head, reason: 'Third reviewer asks for same head.',
  });
  assert.equal(result.reason, 'comment-only-verdict-settled');
  assert.equal(result.triggered, false);
});

test('requestReviewRereview resets moved pending rows independent of reviewer handle residue', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  insertReviewRow(rootDir, {
    reviewStatus: 'pending',
    reviewAttempts: 2,
    lastAttemptedAt: '2026-04-24T12:05:00.000Z',
    postedAt: '2026-04-24T11:55:00.000Z',
    failedAt: '2026-04-24T12:06:00.000Z',
    failureMessage: 'Released reviewer claim after ci-regression-requeued.',
    reviewerSessionUuid: 'session-lease-released',
    reviewerStartedAt: '2026-04-24T12:04:00.000Z',
    reviewerHeadSha: 'head-before-remediation',
    reviewerTimeoutMs: 600000,
    revisionRef: 'head-before-remediation',
  });

  const result = requestReviewRereview({
    rootDir,
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 10,
    requestedAt: '2026-04-24T12:10:00.000Z',
    targetRevisionRef: 'head-after-remediation',
    reason: 'retrigger-review: retry exact head after remediation finished',
  });

  assert.equal(result.triggered, false);
  assert.equal(result.status, 'already-pending');
  assert.equal(result.reviewRow.review_status, 'pending');
  assert.equal(result.reviewRow.review_attempts, 0);
  assert.equal(result.reviewRow.last_attempted_at, null);
  assert.equal(result.reviewRow.failed_at, null);
  assert.equal(result.reviewRow.failure_message, null);
  assert.equal(result.reviewRow.reviewer_session_uuid, null);
  assert.equal(result.reviewRow.reviewer_head_sha, null);
  assert.equal(result.reviewRow.revision_ref, 'head-after-remediation');
  assert.equal(result.reviewRow.rereview_requested_at, '2026-04-24T12:10:00.000Z');
});

test('requestReviewRereview preserves pending attempt history for same-head operator retrigger', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  insertReviewRow(rootDir, {
    reviewStatus: 'pending',
    reviewAttempts: 2,
    lastAttemptedAt: '2026-04-24T12:05:00.000Z',
    postedAt: '2026-04-24T11:55:00.000Z',
    failedAt: '2026-04-24T12:06:00.000Z',
    failureMessage: 'Released reviewer claim after ci-regression-requeued.',
    reviewerSessionUuid: 'session-lease-released',
    reviewerStartedAt: '2026-04-24T12:04:00.000Z',
    reviewerHeadSha: 'head-current',
    reviewerTimeoutMs: 600000,
    revisionRef: 'head-current',
  });

  const result = requestReviewRereview({
    rootDir,
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 10,
    requestedAt: '2026-04-24T12:10:00.000Z',
    targetRevisionRef: 'head-current',
    reason: 'retrigger-review: retry current head',
  });

  assert.equal(result.triggered, false);
  assert.equal(result.status, 'already-pending');
  assert.equal(result.reviewRow.review_status, 'pending');
  assert.equal(result.reviewRow.review_attempts, 2);
  assert.equal(result.reviewRow.last_attempted_at, '2026-04-24T12:05:00.000Z');
  assert.equal(result.reviewRow.failed_at, null);
  assert.equal(result.reviewRow.failure_message, null);
  assert.equal(result.reviewRow.reviewer_session_uuid, null);
  assert.equal(result.reviewRow.rereview_requested_at, '2026-04-24T12:10:00.000Z');
  assert.equal(result.reviewRow.rereview_reason, 'retrigger-review: retry current head');
});

test('requestReviewRereview re-arms CI-blocked rows through the normal reset CAS', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  insertReviewRow(rootDir, {
    reviewStatus: REREVIEW_CI_BLOCKED_STATUS,
    postedAt: null,
    failedAt: '2026-04-24T12:08:00.000Z',
    failureMessage: '[ci-regression-no-job] public-clone-readiness=FAILURE',
  });
  const seededDb = openReviewStateDb(rootDir);
  try {
    seededDb.prepare(
      'UPDATE reviewed_prs SET reviewer_head_sha = ?, revision_ref = ? WHERE repo = ? AND pr_number = ?'
    ).run('head-red', 'head-red', 'laceyenterprises/adversarial-review', 10);
  } finally {
    seededDb.close();
  }

  const result = requestReviewRereview({
    rootDir,
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 10,
    requestedAt: '2026-04-24T12:12:00.000Z',
    targetRevisionRef: 'head-green',
    reason: 'auto-refresh: ci-blocked re-review parked on stale head head-red; current head is head-green',
  });

  assert.equal(result.triggered, true);
  assert.equal(result.status, 'pending');
  assert.equal(result.reviewRow.review_status, 'pending');
  assert.equal(result.reviewRow.revision_ref, 'head-green');
  assert.equal(result.reviewRow.failed_at, null);
  assert.equal(result.reviewRow.failure_message, null);
  assert.equal(result.reviewRow.reviewer_head_sha, null);
  assert.equal(result.reviewRow.rereview_requested_at, '2026-04-24T12:12:00.000Z');
});

test("requestReviewRereview is atomic: a concurrent watcher claim cannot be overwritten back to pending", () => {
  // Pre-CAS, this was a SELECT-then-UPDATE: the helper read the row's
  // status, decided it was eligible, then ran an unconditional UPDATE
  // setting status='pending'. A watcher process that flipped the row
  // to 'reviewing' between those two steps would have its claim
  // overwritten. The fix is a single CAS UPDATE with the eligibility
  // predicate baked into the WHERE clause; this test verifies the
  // race is closed by simulating the interleaving directly.
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  // Seed at 'failed' so the helper would ordinarily reset it to
  // 'pending' (without the race protection). Then simulate the race
  // by flipping the row to 'reviewing' before the helper runs.
  insertReviewRow(rootDir, {
    reviewStatus: 'failed',
    postedAt: null,
    failedAt: '2026-04-24T12:08:00.000Z',
    failureMessage: 'transient OAuth blip',
  });
  const racingDb = openReviewStateDb(rootDir);
  try {
    ensureReviewStateSchema(racingDb);
    racingDb.prepare(
      "UPDATE reviewed_prs SET review_status = 'reviewing', last_attempted_at = ? WHERE pr_number = 10"
    ).run('2026-04-24T12:09:30.000Z');
  } finally {
    racingDb.close();
  }

  const result = requestReviewRereview({
    rootDir,
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 10,
    requestedAt: '2026-04-24T12:10:00.000Z',
    reason: 'should be refused — claim is in flight',
  });

  assert.equal(result.triggered, false);
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'review-in-flight');

  // The row must remain 'reviewing' — the helper must NOT have flipped
  // it. Pre-CAS, the unconditional UPDATE would have overwritten this
  // to 'pending'.
  const db = openReviewStateDb(rootDir);
  try {
    ensureReviewStateSchema(db);
    const row = db.prepare(
      'SELECT review_status, rereview_requested_at FROM reviewed_prs WHERE pr_number = 10'
    ).get();
    assert.equal(row.review_status, 'reviewing', 'in-flight claim survived the rereview attempt');
    assert.equal(row.rereview_requested_at, null, 'rereview metadata not written for blocked reset');
  } finally {
    db.close();
  }
});

test('requestReviewRereview returns review-row-missing when no row exists', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  // Open + close to materialize the schema without inserting a row.
  const db = openReviewStateDb(rootDir);
  ensureReviewStateSchema(db);
  db.close();

  const result = requestReviewRereview({
    rootDir,
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 999,
    requestedAt: '2026-04-24T12:10:00.000Z',
    reason: 'no-op',
  });

  assert.equal(result.triggered, false);
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'review-row-missing');
});

test("requestReviewRereview returns malformed-title-terminal for malformed rows", () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  insertReviewRow(rootDir, {
    reviewStatus: 'malformed',
    reviewer: 'malformed-title',
    postedAt: null,
  });

  const result = requestReviewRereview({
    rootDir,
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 10,
    requestedAt: '2026-04-24T12:10:00.000Z',
    reason: 'should be refused',
  });

  assert.equal(result.triggered, false);
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'malformed-title-terminal');
});

test("requestReviewRereview returns unroutable-bot-terminal for unroutable bot rows", () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  insertReviewRow(rootDir, {
    reviewStatus: 'unroutable-bot-author',
    reviewer: 'unroutable-bot-author',
    postedAt: null,
  });

  const result = requestReviewRereview({
    rootDir,
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 10,
    requestedAt: '2026-04-24T12:10:00.000Z',
    reason: 'should be refused',
  });

  assert.equal(result.triggered, false);
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'unroutable-bot-terminal');
});

test("requestReviewRereview returns argus-security-queued for Argus-routed rows", () => {
  // ASR-04. A re-review request asks for the ADVERSARIAL reviewer to run again,
  // and this row is exactly the row no adversarial reviewer can be resolved for:
  // the title carries no worker prefix and never will. The refusal is unchanged;
  // only the reason is, so an operator can tell "Argus owns this" from "this was
  // dropped". Re-running the SECURITY review is a different verb -- a new head
  // re-enqueues it automatically.
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  insertReviewRow(rootDir, {
    reviewStatus: 'argus-security-queued',
    reviewer: 'argus-security',
    postedAt: null,
  });

  const result = requestReviewRereview({
    rootDir,
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 10,
    requestedAt: '2026-04-24T12:10:00.000Z',
    reason: 'should be refused',
  });

  assert.equal(result.triggered, false);
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'argus-security-queued');
});

test("requestReviewRereview returns pr-not-open for closed PRs", () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  insertReviewRow(rootDir, {
    reviewStatus: 'posted',
    prState: 'closed',
  });

  const result = requestReviewRereview({
    rootDir,
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 10,
    requestedAt: '2026-04-24T12:10:00.000Z',
    reason: 'should be refused',
  });

  assert.equal(result.triggered, false);
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'pr-not-open');
});

test("requestReviewRereview returns already-pending when row is already 'pending'", () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  insertReviewRow(rootDir, {
    reviewStatus: 'pending',
    postedAt: null,
  });

  const result = requestReviewRereview({
    rootDir,
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 10,
    requestedAt: '2026-04-24T12:10:00.000Z',
    reason: 'no-op',
  });

  assert.equal(result.triggered, false);
  assert.equal(result.status, 'already-pending');
});

test("requestReviewRereview refreshes an already-pending row's revision_ref for a newer head", () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  insertReviewRow(rootDir, {
    reviewStatus: 'pending',
    postedAt: null,
  });
  const db = openReviewStateDb(rootDir);
  try {
    db.prepare(
      'UPDATE reviewed_prs SET revision_ref = ?, rereview_requested_at = NULL, rereview_reason = NULL WHERE repo = ? AND pr_number = ?'
    ).run('head-old-238', 'laceyenterprises/adversarial-review', 10);
  } finally {
    db.close();
  }

  const result = requestReviewRereview({
    rootDir,
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 10,
    requestedAt: '2026-09-11T02:30:00.000Z',
    targetRevisionRef: 'head-current-238',
    reason: 'auto-refresh: pending review queued on stale head head-old-238; current head is head-current',
  });

  assert.equal(result.triggered, false);
  assert.equal(result.status, 'already-pending');

  const verify = openReviewStateDb(rootDir);
  try {
    const row = verify.prepare(
      'SELECT review_status, revision_ref, reviewed_at, head_wait_started_at, rereview_requested_at, rereview_reason FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get('laceyenterprises/adversarial-review', 10);
    assert.equal(row.review_status, 'pending');
    assert.equal(row.revision_ref, 'head-current-238');
    assert.equal(row.reviewed_at, '2026-04-24T12:00:00.000Z');
    assert.equal(row.head_wait_started_at, '2026-09-11T02:30:00.000Z');
    assert.equal(row.rereview_requested_at, null);
    assert.equal(row.rereview_reason, null);
  } finally {
    verify.close();
  }

  const sameHead = requestReviewRereview({
    rootDir, repo: 'laceyenterprises/adversarial-review', prNumber: 10,
    requestedAt: '2026-09-11T02:35:00.000Z', targetRevisionRef: 'head-current-238',
    reason: 'auto-refresh: pending review queued on current head',
  });
  assert.equal(sameHead.reviewRow.reviewed_at, '2026-04-24T12:00:00.000Z');
  assert.equal(sameHead.reviewRow.head_wait_started_at, '2026-09-11T02:30:00.000Z');
  assert.equal(sameHead.reviewRow.rereview_requested_at, null);

  const operatorReset = requestReviewRereview({
    rootDir, repo: 'laceyenterprises/adversarial-review', prNumber: 10,
    requestedAt: '2026-09-11T02:40:00.000Z', targetRevisionRef: 'head-current-238',
    reason: 'retrigger-review: retry current head',
  });
  assert.equal(operatorReset.reviewRow.head_wait_started_at, null);
  assert.equal(operatorReset.reviewRow.rereview_requested_at, '2026-09-11T02:40:00.000Z');
  assert.equal(operatorReset.reviewRow.reviewed_at, '2026-04-24T12:00:00.000Z');

  const postedDb = openReviewStateDb(rootDir);
  try {
    postedDb.prepare("UPDATE reviewed_prs SET review_status = 'posted', head_wait_started_at = ?")
      .run('2026-09-11T02:30:00.000Z');
  } finally { postedDb.close(); }
  const rereview = requestReviewRereview({
    rootDir, repo: 'laceyenterprises/adversarial-review', prNumber: 10,
    requestedAt: '2026-09-11T02:50:00.000Z', targetRevisionRef: 'head-next-238',
    reason: 'auto-refresh: posted review is on an older head',
  });
  assert.equal(rereview.triggered, true);
  assert.equal(rereview.reviewRow.head_wait_started_at, null);
  assert.equal(rereview.reviewRow.rereview_requested_at, '2026-09-11T02:50:00.000Z');
  assert.equal(rereview.reviewRow.reviewed_at, '2026-04-24T12:00:00.000Z');
});

test("requestReviewRereview does not treat incidental retrigger-review prose as explicit pending-row override", () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  insertReviewRow(rootDir, {
    reviewStatus: 'pending',
    postedAt: null,
  });

  const result = requestReviewRereview({
    rootDir,
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 10,
    requestedAt: '2026-04-24T12:10:00.000Z',
    reason: 'The retrigger-review command failed before posting a review.',
  });

  assert.equal(result.triggered, false);
  assert.equal(result.status, 'already-pending');

  const db = openReviewStateDb(rootDir);
  try {
    const row = db.prepare(
      'SELECT rereview_requested_at, rereview_reason FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get('laceyenterprises/adversarial-review', 10);
    assert.equal(row.rereview_requested_at, null);
    assert.equal(row.rereview_reason, null);
  } finally {
    db.close();
  }
});

test("requestReviewRereview bumps pending rows only for canonical retrigger-review reasons", () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  insertReviewRow(rootDir, {
    reviewStatus: 'pending',
    postedAt: null,
  });

  const result = requestReviewRereview({
    rootDir,
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 10,
    requestedAt: '2026-04-24T12:10:00.000Z',
    reason: 'retrigger-review: retry current head',
  });

  assert.equal(result.triggered, false);
  assert.equal(result.status, 'already-pending');
  assert.equal(result.reviewRow.rereview_requested_at, '2026-04-24T12:10:00.000Z');
  assert.equal(result.reviewRow.rereview_reason, 'retrigger-review: retry current head');
});


for (const [name, body, status, expected] of [
  ['malformed settled pass', '## Verdict\nComment only', 'posted', true],
  ['well-formed settled pass', '## Blocking issues\n- None.\n## Non-blocking issues\n- None.\n## Verdict\nComment only', 'posted', false],
  ['active reviewer', '## Verdict\nComment only', 'reviewing', false],
]) {
  test(`AMAFIND-01 malformed recovery respects the review CAS: ${name}`, (t) => {
    const rootDir = mkdtempSync(path.join(tmpdir(), 'amafind-review-cas-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const repo = 'fixture/repo';
    insertReviewRow(rootDir, { repo, prNumber: 42, reviewStatus: status, reviewerHeadSha: 'head' });
    const db = openReviewStateDb(rootDir);
    try {
      db.prepare(`INSERT INTO reviewer_passes
        (repo, pr_number, attempt_number, reviewer_class, pass_kind, started_at, status, metadata_json, verdict, body_md, head_sha)
        VALUES (?, ?, 1, 'claude', 'first-pass', '2026-10-03T00:00:00Z', 'completed', '{}', 'comment-only', ?, 'head')`)
        .run(repo, 42, body);
      const result = requestReviewRereview({ rootDir, db, repo, prNumber: 42, targetRevisionRef: 'head',
        reason: 'AMA automated recovery: malformed-findings', automaticMalformedRecovery: true,
        logger: { warn() {}, log() {} } });
      assert.equal(result.triggered, expected);
      assert.equal(db.prepare('SELECT review_status FROM reviewed_prs WHERE repo = ? AND pr_number = 42').get(repo).review_status,
        expected ? 'pending' : status);
    } finally { db.close(); }
  });
}


function withheldHeadFixture(t, { status = 'posted', archived = false } = {}) {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'heldhead-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const head = '5'.repeat(40);
  const repo = 'example/repo';
  const jobId = 'example__repo-pr-7689-final';
  const dir = path.join(rootDir, 'data', 'follow-up-jobs', archived ? 'stopped-archived/2026-10' : 'stopped');
  mkdirSync(dir, { recursive: true });
  const jobPath = path.join(dir, `${jobId}.json`);
  writeFileSync(jobPath, JSON.stringify({
    jobId, repo, prNumber: 7689, status: 'stopped', finalRound: 'comment-only',
    revisionRef: 'e'.repeat(40), reReview: { suppressed: 'comment-only-final-round' },
    completion: { withheldPushHeadSha: head,
      finalRoundOutcome: { completed: false, push: 'reviewed-commit-not-replayed e97991190cc6' } },
  }));
  insertReviewRow(rootDir, { repo, prNumber: 7689, reviewStatus: status, reviewerHeadSha: 'e'.repeat(40), revisionRef: 'e'.repeat(40) });
  const db = openReviewStateDb(rootDir);
  t.after(() => db.close());
  const tick = (overrides = {}) => db.transaction(() => recoverWithheldFinalRoundHead({
    rootDir, repo, prNumber: 7689, headSha: head,
    reviewRow: db.prepare('SELECT * FROM reviewed_prs').get(),
    request: (options) => requestReviewRereview({ ...options, db, inTransaction: true }),
    ...overrides,
  })).immediate();
  return { rootDir, repo, head, jobPath, db, tick };
}

test('HELDHEAD-01 #7689 replay resets exactly one withheld exact head and pages once on failure', (t) => {
  const { head, db, tick } = withheldHeadFixture(t);
  assert.equal(tick({ headSha: '6'.repeat(40) }), null);
  assert.equal(tick({ owned: true }), null);
  assert.equal(tick({ terminal: true }), null);
  assert.equal(tick().triggered, true);
  assert.equal(db.prepare('SELECT revision_ref FROM reviewed_prs').get().revision_ref, head);
  assert.equal(tick().triggered, false);
  db.prepare("UPDATE reviewed_prs SET review_status = 'failed', reviewer_head_sha = ?").run(head);
  assert.equal(tick().page, undefined, 'normal failed-review retry may still recover');
  assert.equal(tick({ terminalFailure: true }).page, true);
  assert.equal(tick({ terminalFailure: true }).page, true, 'delivery failure remains retryable');
});

for (const status of ['posted', 'pending']) {
  for (const failure of ['request-before-reset', 'request-after-reset', 'commit']) {
    test(`HELDHEAD-01 retries the same intent after ${failure} rolls back a ${status} row`, (t) => {
      const { db, tick, head, jobPath } = withheldHeadFixture(t, { status });
      const before = db.prepare('SELECT * FROM reviewed_prs').get();
      const requestedAt = '2026-10-04T14:00:00.000Z';
      if (failure === 'commit') {
        db.pragma('foreign_keys = ON');
        db.exec(`CREATE TABLE commit_parent (id INTEGER PRIMARY KEY);
          CREATE TABLE commit_child (parent_id INTEGER REFERENCES commit_parent(id)
            DEFERRABLE INITIALLY DEFERRED)`);
      }
      assert.throws(() => tick({ requestedAt, request: (options) => {
        if (failure === 'request-before-reset') throw new Error('transient request failure');
        const result = requestReviewRereview({ ...options, db, inTransaction: true });
        if (failure === 'request-after-reset') throw new Error('transient request failure');
        // Deferred constraints fail at COMMIT, after recovery has returned.
        db.prepare('INSERT INTO commit_child (parent_id) VALUES (1)').run();
        return result;
      } }), failure === 'commit' ? /FOREIGN KEY constraint failed/ : /transient request failure/);
      assert.deepEqual(db.prepare('SELECT * FROM reviewed_prs').get(), before);
      const intent = JSON.parse(readFileSync(jobPath, 'utf8')).completion.withheldHeadReReview;
      assert.equal(intent.requestedAt, requestedAt);
      assert.equal(intent.alertedAt, undefined);

      const recovered = tick({ requestedAt: '2026-10-04T14:02:00.000Z' });
      assert.equal(recovered.page, undefined);
      const row = db.prepare('SELECT * FROM reviewed_prs').get();
      assert.equal(row.review_status, 'pending');
      assert.equal(row.revision_ref, head);
      assert.equal(row.rereview_requested_at, requestedAt);
      assert.deepEqual(JSON.parse(readFileSync(jobPath, 'utf8')).completion.withheldHeadReReview, intent);
      assert.equal(tick({ request: () => assert.fail('committed recovery must not reset again') }).triggered, false);
      db.prepare("UPDATE reviewed_prs SET review_status = 'failed', reviewer_head_sha = ?").run(head);
      assert.equal(tick({ requestedAt: '2026-10-04T14:03:00.000Z', terminalFailure: true }).page, true);
      const paged = JSON.parse(readFileSync(jobPath, 'utf8')).completion.withheldHeadReReview;
      assert.equal(paged.requestedAt, requestedAt);
      assert.equal(paged.alertedAt, undefined, 'no delivery acknowledgment has happened');
      assert.equal(tick().page, undefined);
    });
  }
}

test('HELDHEAD-01 missing job and absent archive defer recovery without crashing or resetting', (t) => {
  const { rootDir, tick, jobPath, db } = withheldHeadFixture(t);
  const contents = readFileSync(jobPath, 'utf8');
  const target = path.join(rootDir, 'terminal-job.json');
  writeFileSync(target, contents);
  rmSync(jobPath);
  symlinkSync(target, jobPath);
  // Warm the real scan cache. Removing the symlink target leaves the directory
  // metadata unchanged, reproducing a job disappearing after the scan.
  assert.equal(tick({ headSha: '6'.repeat(40) }), null);
  rmSync(target);
  assert.deepEqual(tick({ request: () => assert.fail('missing job must not reset') }), {
    triggered: false, reason: 'terminal-job-missing',
  });
  assert.equal(db.prepare('SELECT review_status FROM reviewed_prs').get().review_status, 'posted');
  writeFileSync(target, contents);
  assert.equal(tick().triggered, true);
});

test('HELDHEAD-01 recovery locates and updates an archived stopped job', (t) => {
  const { tick, jobPath } = withheldHeadFixture(t, { archived: true });
  assert.equal(tick().triggered, true);
  assert.ok(JSON.parse(readFileSync(jobPath, 'utf8')).completion.withheldHeadReReview);
  assert.equal(tick().triggered, false);
});

for (const status of ['posted', 'pending']) {
  test(`HELDHEAD legacy ${status} exact-head review is preserved without an intent`, (t) => {
    const { head, db, tick, jobPath } = withheldHeadFixture(t, { status });
    db.prepare('UPDATE reviewed_prs SET reviewer_head_sha = ?').run(head);
    assert.equal(tick({ request: () => assert.fail('exact-head review must not reset') }).reason, 'already-reviewed');
    assert.equal(JSON.parse(readFileSync(jobPath, 'utf8')).completion.withheldHeadReReview, undefined);
  });
}

test('HELDHEAD automatic request retains settled comment-only verdict guard', (t) => {
  const { rootDir, repo, head, db } = withheldHeadFixture(t);
  db.prepare(`INSERT INTO reviewer_passes (repo, pr_number, head_sha, reviewer_class, attempt_number, started_at, metadata_json, pass_kind, status, verdict)
    VALUES (?, 7689, ?, 'claude', 1, '2026-10-04T00:00:00Z', '{}', 'first-pass', 'completed', 'comment-only')`).run(repo, head);
  const result = requestReviewRereview({ rootDir, repo, prNumber: 7689, targetRevisionRef: head,
    reason: 'system-held-head-review: recovery', automaticWithheldHeadRecovery: true, db });
  assert.equal(result.reason, 'comment-only-verdict-settled');
});


test('fetchLivePRLifecycle never launches gh after cancellation during throttle backoff', async () => {
  const controller = new AbortController();
  let releaseThrottle;
  let calls = 0;
  const promise = fetchLivePRLifecycle({ repo: 'org/repo', prNumber: 1, signal: controller.signal,
    awaitThrottleImpl: () => new Promise((resolve) => { releaseThrottle = resolve; }),
    execFileImpl: async () => { calls += 1; return { stdout: '{"state":"MERGED"}' }; } });
  controller.abort();
  releaseThrottle();
  assert.equal(await promise, null);
  assert.equal(calls, 0);
});

test('fetchLivePRLifecycle forwards cancellation to a running gh subprocess', async () => {
  const controller = new AbortController();
  const result = await fetchLivePRLifecycle({ repo: 'org/repo', prNumber: 1, signal: controller.signal,
    awaitThrottleImpl: async () => {}, execFileImpl: async (command, args, options) => {
      assert.equal(options.signal, controller.signal);
      controller.abort();
      throw new Error('aborted');
    } });
  assert.equal(result, null);
});


test('fetchLivePRLifecycle requests lifecycle fields without unused check rollup', async () => {
  const result = await fetchLivePRLifecycle({ repo: 'org/repo', prNumber: 1,
    awaitThrottleImpl: async () => {}, execFileImpl: async (command, args) => {
      assert.equal(args[args.indexOf('--json') + 1], 'state,mergedAt,closedAt,labels,headRefOid');
      return { stdout: JSON.stringify({ state: 'OPEN', headRefOid: 'live-head', labels: [] }) };
    } });
  assert.equal(result.headSha, 'live-head');
  assert.equal(result.prState, 'open');
  assert.equal(Object.hasOwn(result, 'statusCheckRollup'), false);
});

test('HOLDRELEASE-01: release re-review preserves every unrelated attempt budget', t => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'hold-release-budgets-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  insertReviewRow(rootDir);
  const db = openReviewStateDb(rootDir);
  try {
    db.prepare(`UPDATE reviewed_prs SET infra_auto_recover_attempts = 3,
      review_population_retry_attempts = 2, review_population_retry_last_at = '2026-10-11T12:00:00Z',
      review_population_retry_head_sha = 'prior'`).run();
    const result = requestReviewRereview({ rootDir, db, repo: 'laceyenterprises/adversarial-review', prNumber: 10,
      preserveBudgets: true, reason: 'hold-release:1: unknown stage', targetRevisionRef: 'current' });
    assert.equal(result.triggered, true);
    assert.equal(result.reviewRow.review_attempts, 1);
    assert.equal(result.reviewRow.infra_auto_recover_attempts, 3);
    assert.equal(result.reviewRow.review_population_retry_attempts, 2);
    assert.equal(result.reviewRow.review_population_retry_last_at, '2026-10-11T12:00:00Z');
    assert.equal(result.reviewRow.review_population_retry_head_sha, 'prior');
  } finally { db.close(); }
});

test('HOLDRELEASE-01: lifecycle mirror refresh preserves the release edge for discovery', t => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'hold-release-mirror-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  insertReviewRow(rootDir);
  let db = openReviewStateDb(rootDir);
  db.prepare(`UPDATE reviewed_prs SET labels_json = '["no-merge-hold"]'`).run();
  db.close();
  persistPRStateToMirror(rootDir, { repo: 'laceyenterprises/adversarial-review', prNumber: 10,
    prState: 'open', headSha: 'current', labels: [] });
  db = openReviewStateDb(rootDir);
  try {
    const release = db.prepare('SELECT * FROM operator_hold_releases').get();
    assert.equal(release.head_sha, 'current');
    assert.equal(release.routed_at, null);
    assert.deepEqual(JSON.parse(release.removed_json), ['no-merge-hold']);
    assert.equal(db.prepare('SELECT labels_json FROM reviewed_prs').get().labels_json, '[]');
  } finally { db.close(); }
});

test('HOLDRELEASE-01: incomplete lifecycle observation cannot erase a held snapshot', t => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'hold-release-incomplete-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  insertReviewRow(rootDir);
  let db = openReviewStateDb(rootDir);
  db.prepare(`UPDATE reviewed_prs SET labels_json = '["no-merge-hold"]'`).run();
  db.close();
  persistPRStateToMirror(rootDir, { repo: 'laceyenterprises/adversarial-review', prNumber: 10, prState: 'open', labels: [] });
  db = openReviewStateDb(rootDir);
  try { assert.equal(db.prepare('SELECT labels_json FROM reviewed_prs').get().labels_json, '["no-merge-hold"]'); }
  finally { db.close(); }
});

test('OWNERPROOF-01: bounded recovery re-arms an old pending head and resets spent review attempts', t => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'ownerproof-review-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  insertReviewRow(rootDir, { reviewStatus: 'pending', reviewAttempts: 100, revisionRef: 'head' });
  const result = requestReviewRereview({ rootDir, repo: 'laceyenterprises/adversarial-review', prNumber: 10,
    targetRevisionRef: 'head', ownerlessRecovery: true, reason: 'system-orphan-head-review:head' });
  assert.equal(result.triggered, true);
  assert.equal(result.reviewRow.review_attempts, 0);
  assert.equal(result.reviewRow.revision_ref, 'head');
});

test('REVIEWHEAD-01: ownerless re-review cannot erase a claim before its child starts', t => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'reviewhead-claim-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const repo = 'example/review-head';
  const requestedAt = '2026-01-01T00:00:15.000Z';
  insertReviewRow(rootDir, { repo, reviewStatus: 'reviewing',
    reviewerSessionUuid: 'synthetic-session', reviewerHeadSha: 'synthetic-head',
    reviewerLeaseExpiresAt: '2026-01-01T00:10:00.000Z', revisionRef: 'synthetic-head' });
  const db = openReviewStateDb(rootDir);
  t.after(() => db.close());
  const before = db.prepare('SELECT * FROM reviewed_prs').get();
  for (const ownerlessRecovery of [false, true]) {
    const result = requestReviewRereview({ rootDir, db, repo, prNumber: 10, requestedAt,
      targetRevisionRef: 'synthetic-head', ownerlessRecovery,
      expectedOwnerlessReviewer: { pgid: null, startedAt: null },
      reason: 'system-orphan-head-review:synthetic-head' });
    assert.equal(result.triggered, false);
    assert.equal(result.reason, 'review-in-flight');
    assert.deepEqual(db.prepare('SELECT * FROM reviewed_prs').get(), before);
  }
});
