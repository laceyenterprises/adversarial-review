import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';
import { meteredExecFile } from './metered-gh.mjs';
import {
  ensureExplicitReviewIntentSchema, findExplicitReviewRequest, recordExplicitReviewIntent, isPrimaryReversalReviewIntent,
  isRemediationReviewIntent, pendingExplicitReviewIntent, primaryReversalReviewRequest, priorityReviewIntent,
} from './explicit-review-intent.mjs';
import { hammerHandoffReviewBypass } from './hammer-handoff-review-bypass.mjs';
import { resolveMaxRemediationRounds } from './hamclose-review-admission.mjs';
import { resolveRoundBudgetForJob, summarizePRRemediationLedger } from './follow-up-jobs.mjs';
import { HAMMER_REVIEW_CYCLE_PARKED, parkOverBudgetHammerReview, readHammerReviewPark,
  releaseHammerReviewPark } from './hammer-review-cycle-cap.mjs';
import { isOperatorHeld } from './operator-hold-labels.mjs';
import { observeHoldRelease } from './operator-hold-release.mjs';
import { parseReviewFindings } from './kernel/review-findings.mjs';
import { execFile } from 'node:child_process';
import Database from 'better-sqlite3';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { CODE_PR_DOMAIN_ID, makeCodePrSubjectExternalId } from './identity-shapes.mjs';
import { awaitThrottleIfNeeded, githubCredential } from './rate-limit-throttle.mjs';
import { ensureReviewCycleCapSchema } from './review-cycle-cap.mjs';
import { duplicateFamilySchemaTableNames, ensureDuplicateFamilySchema } from './duplicate-family-state.mjs';
import { withSqliteBusyRetrySync } from './sqlite-busy-retry.mjs';
import { ensureRepositoryIdentitySchema } from './repository-identity.mjs';
import { isExplicitOperatorRetriggerReason } from './retrigger-review-reason.mjs';
import { REREVIEW_CI_BLOCKED_STATUS } from './review-statuses.mjs';
import { ensureTtmTrackerSchema } from './ttm-tracker.mjs';
import { recordReviewLatencyEvent } from './review-latency-event-writer.mjs';
import { normalizeEffectiveReviewVerdict } from './kernel/verdict.mjs';
import {
  hasCommentOnlyFinalRoundPush,
  hasSettledCommentOnlyReviewHead,
  hasUnprovenCommentOnlyFinalRoundHead,
} from './comment-only-final-round.mjs';
import {
  REVIEWER_PASS_GENUINE_POSTED_REVIEW_WHERE_SQL,
  REVIEWER_PASS_NORMALIZED_POSTED_AT_SQL,
} from './reviewer-pass-posted-review-sql.mjs';

/**
 * AUTHORITATIVE `reviewed_prs.review_status` GRAPH (schema version 10).
 * Derived from the WHERE clauses of the writer statements (watcher.mjs
 * stmtMark* / this file's requestReviewRereview CAS) — those predicates, not
 * prose, are the contract. Keep this block in sync with them and with
 * docs/STATE-MACHINE.md §1.
 *
 *   pending ──────────────┐
 *   pending-upstream ─────┴─► reviewing        (stmtMarkAttemptStarted CAS;
 *                                               pending-upstream only after its
 *                                               file-backed cascade backoff
 *                                               window expires)
 *   failed (infra classes only) ─► reviewing   (dedicated cap-checked CAS,
 *                                               stmtMarkInfraAutoRecoveryAttemptStarted)
 *   failed / same-head pending (token-refresh-pending) ─► reviewing
 *                                              (uncharged CAS, never checks the
 *                                               infra cap;
 *                                               stmtMarkTokenRefreshRecoveryAttemptStarted)
 *   pending (same-head terminal failure) ─► failed
 *                                              (cap exhausted after lease release;
 *                                               finalize evidence for inspection)
 *   reviewing ─► posted                        (review landed; also a narrow
 *                                               failed→posted reconcile CAS for
 *                                               proven reviewer-command-failed
 *                                               rows)
 *   reviewing ─► failed | pending | pending-upstream
 *                                              (terminal failure vs lease
 *                                               release vs transient upstream)
 *   reviewing ─► ci-blocked                    (failed external CI with no
 *                                               follow-up owner, or a confirmed
 *                                               conflicting head with no CI)
 *   reviewing ─► failed-orphan                 (watcher restart; safe recovery
 *                                               unprovable)
 *   failed-orphan ─► pending                   ONLY via the guarded
 *                                              auto-reclaim (lease expired +
 *                                              process group provably dead or
 *                                              session-UUID mismatch + infra
 *                                              cap room) or operator
 *                                              retrigger-review. STICKY
 *                                              otherwise — generic claims must
 *                                              never match it.
 *   posted ─► pending ┐
 *   ci-blocked ─► pending ┘                    ONLY via requestReviewRereview's
 *                                              CAS below (refuses 'reviewing',
 *                                              'malformed', already-'pending';
 *                                              requires an open pr_state).
 *   malformed                                  TERMINAL by design (PR-title
 *                                              worker-class guardrail). No CAS
 *                                              matches it; recovery is a new
 *                                              correctly-titled PR.
 *
 * (The fast-merge lane additionally parks review_status =
 * 'fast_merge_skipped' for authorized bypass heads — see
 * docs/STATE-MACHINE.md §3; it is outside the review loop above.)
 *
 * Invariants the graph encodes: 'reviewing' is a durable in-flight CLAIM, so
 * nothing may reset it except its own settle path; non-infra 'failed' rows
 * keep their evidence until a replacement claim wins; and every transition is
 * a single-statement compare-and-swap so two processes can never both own a
 * row. Pinned by test/watcher-atomic-claim.test.mjs,
 * test/watcher-claim-loop.test.mjs, and test/review-state*.test.mjs.
 */
const DEFAULT_BUSY_TIMEOUT_MS = 100;
const DEFAULT_LIVE_PR_LOOKUP_TIMEOUT_MS = 15_000;
const REVIEW_STATE_SCHEMA_VERSION = 12;
const REVIEW_STATE_MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const execFileAsyncDefault = promisify(execFile);
const REVIEW_STATE_TABLE_NAMES = new Set([
  'reviewed_prs',
  'explicit_review_intents',
  'comment_deliveries',
  'reviewer_passes',
  'review_findings',
  'review_finding_replies',
  'review_finding_remediations',
  'review_finding_disputes',
  'review_latency_events',
  'pr_merge_closeouts',
  'review_cycle_verdicts',
  'review_cycle_counters',
  'ttm_flag_events',
  'ttm_flag_state',
  'watcher_db_canary',
  ...duplicateFamilySchemaTableNames(),
]);

const REVIEWED_PRS_HEAD_SHA_COLUMNS = Object.freeze([
  'head_sha',
  'headSha',
  'head_ref_oid',
  'headRefOid',
]);
const REVIEW_STATE_RESET_ASSIGNMENTS = Object.freeze([
  ['review_status', "'pending'"],
  ['review_attempts', '0'],
  ['last_attempted_at', 'NULL'],
  ['posted_at', 'NULL'],
  ['failed_at', 'NULL'],
  ['failure_message', 'NULL'],
  ['rereview_requested_at', 'NULL'],
  ['rereview_ci_admission_json', 'NULL'],
  ['rereview_reason', 'NULL'],
  ['head_wait_started_at', 'NULL'],
  ['reviewer_session_uuid', 'NULL'],
  ['reviewer_pgid', 'NULL'],
  ['reviewer_started_at', 'NULL'],
  ['reviewer_head_sha', 'NULL'],
  ['codex_broker_provider', 'NULL'],
  ['reviewer_timeout_ms', 'NULL'],
  ['reviewer_lease_expires_at', 'NULL'],
  ['quota_reset_at_utc', 'NULL'],
  ['infra_auto_recover_attempts', '0'],
  ['review_population_retry_attempts', '0'],
  ['review_population_retry_last_at', 'NULL'],
  ['review_population_retry_head_sha', 'NULL'],
]);

function buildReviewStateResetAssignments({ condition = null, overrides = {} } = {}) {
  return REVIEW_STATE_RESET_ASSIGNMENTS.map(([column, resetValue]) => {
    const assignmentValue = Object.prototype.hasOwnProperty.call(overrides, column)
      ? overrides[column]
      : resetValue;
    if (!condition) return `${column} = ${assignmentValue}`;
    return `${column} = CASE
                  WHEN ${condition}
                  THEN ${assignmentValue}
                  ELSE ${column}
                END`;
  }).join(',\n                ');
}

function openReviewStateDb(rootDir, { busyTimeoutMs = DEFAULT_BUSY_TIMEOUT_MS } = {}) {
  mkdirSync(join(rootDir, 'data'), { recursive: true });
  const db = new Database(join(rootDir, 'data', 'reviews.db'));
  db.pragma(`busy_timeout = ${Math.max(0, Number(busyTimeoutMs) || 0)}`);
  return db;
}

function ensureReviewStateSchema(db) {
  // Commit fresh schema DDL together to avoid per-statement journal cycles.
  const hasSchema = () => db.prepare('SELECT 1 FROM main.sqlite_schema LIMIT 1').get() !== undefined;
  if (!db.inTransaction && !hasSchema()) {
    const bootstrap = db.transaction(() => {
      // A racing connection may have finished bootstrap or committed only
      // part of the schema. Full installation sets user_version last.
      if (db.pragma('main.user_version', { simple: true }) < REVIEW_STATE_SCHEMA_VERSION) {
        installReviewStateSchema(db);
      }
    });
    bootstrap.immediate();
    ensureRepositoryIdentitySchema(db);
    return;
  }
  installReviewStateSchema(db);
}

function installReviewStateSchema(db) {
  ensureExplicitReviewIntentSchema(db);

  ensureRepositoryIdentitySchema(db);
  db.exec(`CREATE TABLE IF NOT EXISTS ham_finding_disputes (
    repo TEXT NOT NULL, pr_number INTEGER NOT NULL, identity TEXT NOT NULL,
    requests INTEGER NOT NULL DEFAULT 0, refusals INTEGER NOT NULL DEFAULT 0,
    paged INTEGER NOT NULL DEFAULT 0, head_sha TEXT, comment_id TEXT,
    comment_author TEXT, comment_sha256 TEXT, PRIMARY KEY(repo, pr_number, identity))`);
  // Upgrade helper-created HAMINTENT-02 stores without resetting their budgets.
  // HAMFINAL-01 columns record the hammer's final `withdrawn-by-hammer` adjudication.
  for (const column of ['head_sha', 'comment_id', 'comment_author', 'comment_sha256', 'reserved_at',
    'resolution', 'resolved_at', 'finding_reviewed_head', 'evidence_sha256', 'reply_id', 'review_body_sha256']) {
    addColumnIfMissing(db, `ALTER TABLE ham_finding_disputes ADD COLUMN ${column} TEXT`);
  }
  db.exec(`CREATE TABLE IF NOT EXISTS review_failure_archive (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    repo TEXT NOT NULL, pr_number INTEGER NOT NULL,
    archived_at TEXT NOT NULL, reason TEXT NOT NULL, row_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_review_failure_archive_pr
    ON review_failure_archive (repo, pr_number, id);
  CREATE INDEX IF NOT EXISTS idx_review_failure_archive_age
    ON review_failure_archive (archived_at)`);

  db.exec(`
    CREATE TABLE IF NOT EXISTS reviewed_prs (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      repo              TEXT NOT NULL,
      pr_number         INTEGER NOT NULL,
      domain_id         TEXT,
      subject_external_id TEXT,
      revision_ref      TEXT,
      reviewed_at       TEXT NOT NULL,
      reviewer          TEXT NOT NULL,
      pr_state          TEXT NOT NULL DEFAULT 'open',
      is_draft          INTEGER NOT NULL DEFAULT 0,
      merged_at         TEXT,
      closed_at         TEXT,
      terminal_sync_pending INTEGER NOT NULL DEFAULT 0,
      linear_ticket     TEXT,
      review_status     TEXT NOT NULL DEFAULT 'posted',
      review_attempts   INTEGER NOT NULL DEFAULT 0,
      last_attempted_at TEXT,
      posted_at         TEXT,
      failed_at         TEXT,
      failure_message   TEXT,
      rereview_requested_at TEXT,
      rereview_ci_admission_json TEXT,
      rereview_reason   TEXT,
      head_wait_started_at TEXT,
      labels_json       TEXT,
      fast_merge_audit_status TEXT,
      fast_merge_audit_payload_json TEXT,
      fast_merge_audit_error TEXT,
      reviewer_session_uuid TEXT,
      reviewer_pgid     INTEGER,
      reviewer_started_at TEXT,
      reviewer_head_sha TEXT,
      codex_broker_provider TEXT,
      reviewer_timeout_ms INTEGER,
      reviewer_lease_expires_at TEXT,
      quota_reset_at_utc TEXT,
      review_population_retry_attempts INTEGER NOT NULL DEFAULT 0,
      review_population_retry_last_at TEXT,
      review_population_retry_head_sha TEXT,
      pipeline_stage_states_json TEXT,
      argus_classified_head_sha TEXT,
      UNIQUE(repo, pr_number)
    )
  `);

  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN is_draft INTEGER NOT NULL DEFAULT 0`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN pr_state TEXT NOT NULL DEFAULT 'open'`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN merged_at TEXT`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN closed_at TEXT`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN terminal_sync_pending INTEGER NOT NULL DEFAULT 0`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN linear_ticket TEXT`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN review_status TEXT NOT NULL DEFAULT 'posted'`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN review_attempts INTEGER NOT NULL DEFAULT 0`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN last_attempted_at TEXT`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN posted_at TEXT`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN failed_at TEXT`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN failure_message TEXT`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN rereview_requested_at TEXT`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN rereview_ci_admission_json TEXT`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN rereview_reason TEXT`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN head_wait_started_at TEXT`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN labels_json TEXT`);
  // `fast_merge_authorized_head_sha` is intentionally migration-owned by
  // 20260520_fast_merge_authorization.sql. The audit retry columns stay here
  // because a PR-branch build briefly created live DBs before the audit
  // sentinel existed; idempotent schema convergence is the only safe common
  // path for those DBs and fresh checkouts.
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN fast_merge_audit_status TEXT`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN fast_merge_audit_payload_json TEXT`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN fast_merge_audit_error TEXT`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN reviewer_session_uuid TEXT`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN reviewer_pgid INTEGER`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN reviewer_started_at TEXT`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN reviewer_head_sha TEXT`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN codex_broker_provider TEXT`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN reviewer_timeout_ms INTEGER`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN reviewer_lease_expires_at TEXT`);
  // HRR review-lane: durable provider usage-cap reset time. Owned by
  // 20260622_quota_reset_at_utc.sql; kept here too as an idempotent backstop for
  // DBs that briefly existed before the migration sentinel (same rationale as
  // the fast_merge_audit_* columns above).
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN quota_reset_at_utc TEXT`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN review_population_retry_attempts INTEGER NOT NULL DEFAULT 0`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN review_population_retry_last_at TEXT`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN review_population_retry_head_sha TEXT`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN domain_id TEXT`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN subject_external_id TEXT`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN revision_ref TEXT`);
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN pipeline_stage_states_json TEXT`);
  // ASR-04: the head SHA whose security surface has already been classified.
  // The classifier needs the PR's changed-file list, which is a GitHub call; the
  // memo turns that into one call per HEAD instead of one per tick. It is a
  // cache, never an authority — a new head leaves it stale and re-classifies, so
  // losing the column costs API calls and never costs a review. Kept in the
  // ensure-schema backstop rather than a migration file for the same reason the
  // fast_merge_audit_* columns are: this repo has no migration runner, and the
  // idempotent convergence path is the only one every live DB takes.
  addReviewedPRsColumnIfMissing(db, `ALTER TABLE reviewed_prs ADD COLUMN argus_classified_head_sha TEXT`);

  backfillReviewedPRSubjectIdentity(db);

  runReviewStateMigrations(db);
  ensureReviewCycleCapSchema(db);
  ensureTtmTrackerSchema(db);
  ensureDuplicateFamilySchema(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS watcher_db_canary (
      id         TEXT PRIMARY KEY,
      token      TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  // Handles DBs that briefly saw the inline reviewer_passes schema before the
  // migration runner became the canonical path.
  addColumnIfMissing(db, `ALTER TABLE reviewer_passes ADD COLUMN ended_at TEXT`);
  addColumnIfMissing(db, `ALTER TABLE reviewer_passes ADD COLUMN reviewer_model TEXT`);
  addColumnIfMissing(db, `ALTER TABLE reviewer_passes ADD COLUMN reasoning_effort TEXT`);
  addColumnIfMissing(db, `ALTER TABLE reviewer_passes ADD COLUMN token_input INTEGER`);
  addColumnIfMissing(db, `ALTER TABLE reviewer_passes ADD COLUMN token_output INTEGER`);
  addColumnIfMissing(db, `ALTER TABLE reviewer_passes ADD COLUMN token_total INTEGER`);
  // TOKCAP-01 reads this table from data/reviews.db for fleet quota projection.
  db.exec(`CREATE TABLE IF NOT EXISTS reviewer_rate_limit_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pass_id INTEGER NOT NULL REFERENCES reviewer_passes(pass_id),
    observed_at TEXT NOT NULL,
    limit_id TEXT,
    model TEXT,
    window_kind TEXT,
    used_percent REAL,
    window_minutes INTEGER,
    resets_at TEXT,
    plan_type TEXT,
    rate_limit_reached_type TEXT,
    UNIQUE(pass_id, observed_at, limit_id, window_kind)
  )`);
  addColumnIfMissing(db, `ALTER TABLE reviewer_rate_limit_snapshots ADD COLUMN window_kind TEXT`);
  // Full-fidelity token breakdown parity with the session ledger
  // (token_usage_reasoning / token_usage_tool_context): reviewer passes must
  // record reasoning and tool-use tokens, not just input/output/cache.
  addColumnIfMissing(db, `ALTER TABLE reviewer_passes ADD COLUMN token_reasoning INTEGER`);
  addColumnIfMissing(db, `ALTER TABLE reviewer_passes ADD COLUMN token_tool_context INTEGER`);
  // Use the head SHA a reviewer pass reviewed, so the completed-rereview
  // budget counter can key per (repo, pr, head). Keep this in the idempotent
  // schema-convergence path because SQLite has no ADD COLUMN IF NOT EXISTS.
  addColumnIfMissing(db, `ALTER TABLE reviewer_passes ADD COLUMN head_sha TEXT`);
  db.exec(`
    CREATE TABLE IF NOT EXISTS review_latency_events (
      event_id             INTEGER PRIMARY KEY AUTOINCREMENT,
      repo                 TEXT,
      pr_number            INTEGER,
      domain_id            TEXT,
      subject_external_id  TEXT,
      revision_ref         TEXT,
      event_type           TEXT NOT NULL,
      stage                TEXT NOT NULL,
      at                   TEXT NOT NULL,
      source               TEXT NOT NULL DEFAULT 'unknown',
      source_ref           TEXT,
      idempotency_key      TEXT,
      reason               TEXT,
      payload_json         TEXT NOT NULL DEFAULT '{}',
      recorded_at          TEXT NOT NULL DEFAULT (datetime('now')),
      CHECK (json_valid(payload_json))
    );

    CREATE UNIQUE INDEX IF NOT EXISTS review_latency_events_idempotency_unique
      ON review_latency_events(event_type, idempotency_key)
      WHERE idempotency_key IS NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_review_latency_events_subject_at
      ON review_latency_events(repo, pr_number, at);

    CREATE INDEX IF NOT EXISTS idx_review_latency_events_at
      ON review_latency_events(at);

    CREATE INDEX IF NOT EXISTS idx_review_latency_events_type_at
      ON review_latency_events(event_type, at);

    CREATE INDEX IF NOT EXISTS idx_reviewer_passes_head
      ON reviewer_passes(repo, pr_number, pass_kind, head_sha);

    CREATE INDEX IF NOT EXISTS idx_reviewer_passes_repo_started_at
      ON reviewer_passes(repo COLLATE NOCASE, started_at);

    CREATE INDEX IF NOT EXISTS idx_reviewer_passes_observation
      ON reviewer_passes(repo COLLATE NOCASE, pr_number, status, pass_id DESC);

    -- Bound readyz failure diagnostics to the requested status/time window.
    CREATE INDEX IF NOT EXISTS idx_reviewer_passes_status_ended_at
      ON reviewer_passes(status, ended_at);

    CREATE INDEX IF NOT EXISTS idx_pr_merge_closeouts_observation
      ON pr_merge_closeouts(repo COLLATE NOCASE, pr_number);

    CREATE INDEX IF NOT EXISTS idx_reviewer_passes_posted_review_freshness
      ON reviewer_passes(
        ${REVIEWER_PASS_NORMALIZED_POSTED_AT_SQL}
      )
      WHERE ${REVIEWER_PASS_GENUINE_POSTED_REVIEW_WHERE_SQL};

    CREATE UNIQUE INDEX IF NOT EXISTS reviewed_prs_identity_round_kind_unique
      ON reviewed_prs(domain_id, subject_external_id, revision_ref);

    CREATE INDEX IF NOT EXISTS reviewed_prs_identity_lookup_idx
      ON reviewed_prs(domain_id, subject_external_id, revision_ref);

    PRAGMA user_version = ${REVIEW_STATE_SCHEMA_VERSION};
  `);
}

function getReviewRow(db, { repo, prNumber }) {
  return db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?').get(repo, prNumber) || null;
}

function readLatestCompletedReviewerPassEndedAt(db, { repo, prNumber }) {
  // status = 'completed' is load-bearing — failed / failed-orphan passes
  // with an ended_at must NOT shift the closeout lower bound forward,
  // because no actual reviewer output landed for those passes. Operator
  // commentary posted between a failed pass and the eventual successful
  // re-review must remain inside the closeout window.
  return db.prepare(
    `SELECT MAX(ended_at) AS ended_at
       FROM reviewer_passes
      WHERE repo = ?
        AND pr_number = ?
        AND pass_kind IN ('first-pass', 'rereview')
        AND status = 'completed'
        AND ended_at IS NOT NULL`
  ).get(repo, prNumber)?.ended_at || null;
}

function readReviewerPassLogins(db, { repo, prNumber, reviewerLoginResolver = () => null } = {}) {
  const rows = db.prepare(
    `SELECT reviewer_class, reviewer_model
       FROM reviewer_passes
      WHERE repo = ?
        AND pr_number = ?
        AND pass_kind IN ('first-pass', 'rereview')`
  ).all(repo, prNumber);
  const logins = [];
  const seen = new Set();
  for (const row of rows) {
    for (const candidate of [row?.reviewer_model, row?.reviewer_class]) {
      const login = reviewerLoginResolver(candidate, row);
      const normalized = String(login || '').trim().toLowerCase();
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      logins.push(login);
    }
  }
  return logins;
}

// Settled-empty rows are re-scraped on a slower cadence (default 1 hour)
// so a late closeout that lands past the 10-minute settle window still
// has a path to be observed and upgrade the row. Without this, the
// terminal-empty decision is permanent the first time it fires.
const SETTLED_EMPTY_RESCRAPE_AFTER_MS = 60 * 60 * 1000;
// Stop re-scraping settled-empty rows once they are this old past merge.
// Matches the scraper's post-merge comment-window cap (24h) so the
// pending list does not grow unboundedly over the lifetime of the daemon
// and we don't keep paying for `gh api` calls against month-old PRs.
const SETTLED_EMPTY_RESCRAPE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function listPendingMergeCloseouts(db, {
  limit = Number.POSITIVE_INFINITY,
  settledEmptyRescrapeAfterMs = SETTLED_EMPTY_RESCRAPE_AFTER_MS,
  settledEmptyRescrapeMaxAgeMs = SETTLED_EMPTY_RESCRAPE_MAX_AGE_MS,
  now = new Date(),
} = {}) {
  const rescrapeBeforeIso = new Date(now.getTime() - settledEmptyRescrapeAfterMs).toISOString();
  const maxAgeCutoffIso = new Date(now.getTime() - settledEmptyRescrapeMaxAgeMs).toISOString();
  // Fresh-debt first (never scraped or scraped but not settled), then
  // settled-empty rows that have aged past the rescrape threshold.
  // Within fresh debt, lower attempt counts win so chronic failures do
  // not monopolize the per-tick batch. Newest-merged first as a final
  // tiebreaker to prioritize the just-merged tail after a watcher
  // outage or gh blip.
  const rows = db.prepare(
    `SELECT reviewed_prs.repo,
            reviewed_prs.pr_number,
            reviewed_prs.merged_at,
            COALESCE(pr_merge_closeouts.scrape_attempt_count, 0) AS scrape_attempt_count,
            pr_merge_closeouts.empty_confirmed_at AS empty_confirmed_at,
            pr_merge_closeouts.scrape_last_checked_at AS scrape_last_checked_at
       FROM reviewed_prs
       LEFT JOIN pr_merge_closeouts
         ON pr_merge_closeouts.repo = reviewed_prs.repo
        AND pr_merge_closeouts.pr_number = reviewed_prs.pr_number
      WHERE reviewed_prs.pr_state = 'merged'
        AND (pr_merge_closeouts.closeout_body_md IS NULL)
        AND (
          pr_merge_closeouts.repo IS NULL
          OR pr_merge_closeouts.empty_confirmed_at IS NULL
          OR (
            (
              pr_merge_closeouts.scrape_last_checked_at IS NULL
              OR pr_merge_closeouts.scrape_last_checked_at <= ?
            )
            AND (
              reviewed_prs.merged_at IS NULL
              OR reviewed_prs.merged_at >= ?
            )
          )
        )
      ORDER BY
        CASE WHEN pr_merge_closeouts.empty_confirmed_at IS NULL THEN 0 ELSE 1 END ASC,
        COALESCE(pr_merge_closeouts.scrape_attempt_count, 0) ASC,
        reviewed_prs.merged_at DESC,
        reviewed_prs.id DESC`
  ).all(rescrapeBeforeIso, maxAgeCutoffIso);
  if (!Number.isFinite(limit)) return rows;
  return rows.slice(0, Math.max(0, Number(limit) || 0));
}

function recordMergeCloseoutScrapeFailure(db, {
  repo,
  prNumber,
  mergedAt = null,
  scrapeLastCheckedAt = new Date().toISOString(),
  errorMessage = null,
} = {}) {
  const truncatedError = errorMessage
    ? String(errorMessage).slice(0, 2000)
    : null;
  // gh_artifact_refs left NULL on the failure path. The 20260529 CHECK
  // forbids non-NULL refs when closeout_body_md is NULL, and a failed
  // scrape has neither a body nor artifacts to attribute — NULL is the
  // correct value regardless of whether 20260530 has rebuilt the table
  // to drop that CHECK.
  db.prepare(
    `INSERT INTO pr_merge_closeouts (
       repo,
       pr_number,
       scrape_last_checked_at,
       merged_at,
       scrape_attempt_count,
       scrape_last_error
     ) VALUES (?, ?, ?, ?, 1, ?)
     ON CONFLICT(repo, pr_number) DO UPDATE SET
       scrape_last_checked_at = excluded.scrape_last_checked_at,
       merged_at = COALESCE(pr_merge_closeouts.merged_at, excluded.merged_at),
       scrape_attempt_count = COALESCE(pr_merge_closeouts.scrape_attempt_count, 0) + 1,
       scrape_last_error = excluded.scrape_last_error`
  ).run(
    repo,
    prNumber,
    scrapeLastCheckedAt,
    mergedAt || null,
    truncatedError
  );
  return db.prepare(
    'SELECT * FROM pr_merge_closeouts WHERE repo = ? AND pr_number = ?'
  ).get(repo, prNumber) || null;
}

function recordMergeCloseout(db, {
  repo,
  prNumber,
  mergedAt,
  scrapeLastCheckedAt = new Date().toISOString(),
  closeoutBodyMd = null,
  closeoutAuthors = null,
  closeoutPostedAt = null,
  bodyCapturedAt = null,
  emptyConfirmedAt = null,
  ghArtifactRefs = null,
} = {}) {
  const hasBody = typeof closeoutBodyMd === 'string' && closeoutBodyMd.length > 0;
  const authorsJson = hasBody && Array.isArray(closeoutAuthors)
    ? JSON.stringify(closeoutAuthors)
    : null;
  const artifactRefsJson = JSON.stringify(Array.isArray(ghArtifactRefs) ? ghArtifactRefs : []);

  db.prepare(
    `INSERT INTO pr_merge_closeouts (
       repo,
       pr_number,
       closeout_body_md,
       closeout_authors_json,
       closeout_posted_at,
       body_captured_at,
       scrape_last_checked_at,
       empty_confirmed_at,
       merged_at,
       gh_artifact_refs
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(repo, pr_number) DO UPDATE SET
       scrape_last_checked_at = excluded.scrape_last_checked_at,
       merged_at = COALESCE(pr_merge_closeouts.merged_at, excluded.merged_at),
       closeout_body_md = CASE
         WHEN excluded.closeout_body_md IS NOT NULL THEN excluded.closeout_body_md
         ELSE pr_merge_closeouts.closeout_body_md
       END,
       closeout_authors_json = CASE
         WHEN excluded.closeout_body_md IS NOT NULL THEN excluded.closeout_authors_json
         ELSE pr_merge_closeouts.closeout_authors_json
       END,
       closeout_posted_at = CASE
         WHEN excluded.closeout_body_md IS NOT NULL THEN excluded.closeout_posted_at
         ELSE pr_merge_closeouts.closeout_posted_at
       END,
       body_captured_at = CASE
         WHEN excluded.closeout_body_md IS NOT NULL THEN excluded.body_captured_at
         ELSE pr_merge_closeouts.body_captured_at
       END,
       empty_confirmed_at = CASE
         WHEN excluded.closeout_body_md IS NOT NULL THEN NULL
         WHEN pr_merge_closeouts.closeout_body_md IS NOT NULL THEN NULL
         WHEN excluded.empty_confirmed_at IS NOT NULL THEN COALESCE(pr_merge_closeouts.empty_confirmed_at, excluded.empty_confirmed_at)
         ELSE pr_merge_closeouts.empty_confirmed_at
       END,
       gh_artifact_refs = CASE
         WHEN excluded.closeout_body_md IS NOT NULL THEN excluded.gh_artifact_refs
         WHEN pr_merge_closeouts.gh_artifact_refs IS NOT NULL THEN pr_merge_closeouts.gh_artifact_refs
         ELSE excluded.gh_artifact_refs
       END,
       scrape_attempt_count = CASE
         -- Reset on any terminal success path: body captured OR settled-empty
         -- confirmed. Otherwise a row that accumulated N failures then recovered
         -- to settled-empty would keep a stale scrape_attempt_count forever and
         -- trigger triage dashboards / alerts that page on chronic-failure rows
         -- that have already recovered.
         WHEN excluded.closeout_body_md IS NOT NULL THEN 0
         WHEN excluded.empty_confirmed_at IS NOT NULL
              AND pr_merge_closeouts.closeout_body_md IS NULL THEN 0
         ELSE pr_merge_closeouts.scrape_attempt_count
       END,
       scrape_last_error = CASE
         WHEN excluded.closeout_body_md IS NOT NULL THEN NULL
         WHEN excluded.empty_confirmed_at IS NOT NULL
              AND pr_merge_closeouts.closeout_body_md IS NULL THEN NULL
         ELSE pr_merge_closeouts.scrape_last_error
       END`
  ).run(
    repo,
    prNumber,
    hasBody ? closeoutBodyMd : null,
    authorsJson,
    hasBody ? closeoutPostedAt : null,
    hasBody ? (bodyCapturedAt || scrapeLastCheckedAt) : null,
    scrapeLastCheckedAt,
    hasBody ? null : emptyConfirmedAt,
    mergedAt || null,
    artifactRefsJson
  );

  return db.prepare(
    'SELECT * FROM pr_merge_closeouts WHERE repo = ? AND pr_number = ?'
  ).get(repo, prNumber) || null;
}

function runReviewStateMigrations(db, { migrationsDir = REVIEW_STATE_MIGRATIONS_DIR } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id         TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);
  let migrationNames;
  try {
    migrationNames = readdirSync(migrationsDir)
      .filter((name) => name.endsWith('.sql'))
      .sort();
  } catch (err) {
    if (err?.code === 'ENOENT') return;
    throw err;
  }
  const hasMigration = db.prepare('SELECT 1 FROM schema_migrations WHERE id = ?');
  const recordMigration = db.prepare('INSERT OR IGNORE INTO schema_migrations(id) VALUES (?)');
  for (const name of migrationNames) {
    if (hasMigration.get(name)) continue;
    const sql = readFileSync(join(migrationsDir, name), 'utf8');
    const applyMigration = db.transaction(() => {
      execIdempotentMigrationSql(db, sql);
      recordMigration.run(name);
    });
    applyMigration();
  }
}

function execIdempotentMigrationSql(db, sql) {
  try {
    db.exec(sql);
    return;
  } catch (err) {
    if (!(err?.code === 'SQLITE_ERROR' && /duplicate column name/i.test(err.message || ''))) throw err;
  }
  for (const statement of splitSqlStatements(sql)) {
    try {
      db.exec(statement);
    } catch (err) {
      if (err?.code === 'SQLITE_ERROR' && /duplicate column name/i.test(err.message || '')) continue;
      throw err;
    }
  }
}

function splitSqlStatements(sql) {
  const statements = [];
  let current = '';
  let quote = null;
  let inTrigger = false;
  for (const char of stripSqlComments(sql)) {
    if (quote) {
      current += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      current += char;
      continue;
    }
    if (char !== ';') {
      current += char;
      continue;
    }
    const statement = current.trim();
    if (!statement) {
      current = '';
      continue;
    }
    if (!inTrigger && /^CREATE\s+TRIGGER\b/i.test(statement) && !/\bEND\s*$/i.test(statement)) {
      inTrigger = true;
      current += char;
      continue;
    }
    if (inTrigger && !/\bEND\s*$/i.test(statement)) {
      current += char;
      continue;
    }
    statements.push(`${statement};`);
    current = '';
    inTrigger = false;
  }
  const trailing = current.trim();
  if (trailing) statements.push(trailing);
  return statements;
}

function stripSqlComments(sql) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*--.*$/gm, '');
}

function addReviewedPRsColumnIfMissing(db, sql) {
  addColumnIfMissing(db, sql);
}

function addColumnIfMissing(db, sql) {
  try {
    db.exec(sql);
  } catch (err) {
    if (err?.code === 'SQLITE_ERROR' && /duplicate column name/i.test(err.message || '')) return;
    throw err;
  }
}

function assertKnownReviewStateTableName(tableName) {
  const value = String(tableName || '');
  if (!REVIEW_STATE_TABLE_NAMES.has(value)) {
    throw new TypeError(`Unknown review-state table name: ${tableName}`);
  }
  return value;
}

function tableColumns(db, tableName) {
  const safeTableName = assertKnownReviewStateTableName(tableName);
  return db.prepare(`PRAGMA table_info("${safeTableName}")`).all().map((column) => column.name);
}

function pickExistingColumn(db, tableName, candidates) {
  const columnSet = new Set(tableColumns(db, tableName));
  return candidates.find((candidate) => columnSet.has(candidate)) || null;
}

function backfillReviewedPRSubjectIdentity(db) {
  // RSB-01: probe before writing.
  //
  // This runs from schema init, i.e. on EVERY review-state DB open, and the
  // UPDATE below is a write. SQLite takes a RESERVED/EXCLUSIVE lock for a write
  // even when it matches zero rows, and this DB is not in WAL mode, so that lock
  // blocks readers outright. Once the backfill has actually completed — which is
  // the steady state forever after the migration — every one of those opens was
  // paying for a write lock that could not change a single row.
  //
  // Measured on the live watcher DB on 2026-08-24: 0 of 4561 `reviewed_prs` rows
  // still needed the backfill, yet `review-state-subject-identity-backfill` was
  // the ONLY operation hitting SQLITE_BUSY in the watcher log — 528 events, with
  // the retry ladder (250ms doubling) reaching 6/7 sixty times. Summing the
  // ladder, the watcher spent roughly 20 minutes asleep on lock retries, which
  // showed up as reviewer-dispatch drains of 400-900s and a watcher heartbeat
  // breach (1036s > 900s SLA).
  //
  // A SELECT does not take a write lock, so the read-only probe is cheap in the
  // steady state and the write is still performed, unchanged and under the same
  // retry wrapper, whenever there is genuinely something to backfill.
  const needsBackfill = withSqliteBusyRetrySync(() => db.prepare(
    `SELECT 1
       FROM reviewed_prs
      WHERE domain_id IS NULL
        AND repo IS NOT NULL
        AND pr_number IS NOT NULL
      LIMIT 1`
  ).get(), { label: 'review-state-subject-identity-backfill-probe' });
  if (!needsBackfill) return;

  withSqliteBusyRetrySync(() => {
    const headShaColumn = pickExistingColumn(db, 'reviewed_prs', REVIEWED_PRS_HEAD_SHA_COLUMNS);
    const revisionExpr = headShaColumn ? `"${headShaColumn}"` : 'NULL';

    db.prepare(
      `UPDATE reviewed_prs
          SET domain_id = ?,
              subject_external_id = repo || '#' || pr_number,
              revision_ref = ${revisionExpr}
        WHERE domain_id IS NULL
          AND repo IS NOT NULL
          AND pr_number IS NOT NULL`
    ).run(CODE_PR_DOMAIN_ID);
  }, { label: 'review-state-subject-identity-backfill' });
}

function normalizeSubjectIdentity({ domainId, domain_id, subjectExternalId, subject_external_id, revisionRef, revision_ref } = {}) {
  return {
    domainId: domainId ?? domain_id ?? null,
    subjectExternalId: subjectExternalId ?? subject_external_id ?? null,
    revisionRef: revisionRef ?? revision_ref ?? null,
  };
}

function getReviewRowBySubjectIdentity(db, identity) {
  const { domainId, subjectExternalId, revisionRef } = normalizeSubjectIdentity(identity);
  if (!domainId || !subjectExternalId || !revisionRef) return null;
  return db.prepare(
    `SELECT *
       FROM reviewed_prs
      WHERE domain_id = ?
        AND subject_external_id = ?
        AND revision_ref = ?
      ORDER BY id DESC
      LIMIT 1`
  ).get(domainId, subjectExternalId, revisionRef) || null;
}

function lookupReviewRowDualRead(db, {
  repo,
  prNumber,
  domainId,
  subjectExternalId,
  revisionRef,
  legacyRevisionProven = false,
} = {}) {
  // Reserved for the typed-identity read migration. Current hot
  // paths still read by legacy repo/pr_number while writes backfill the new
  // identity columns; keep this helper available so the gate/follow-up readers
  // can switch call sites incrementally without changing the exported surface.
  const normalizedSubjectExternalId = subjectExternalId || makeCodePrSubjectExternalId(repo, prNumber);
  const typedRow = getReviewRowBySubjectIdentity(db, {
    domainId: domainId || (normalizedSubjectExternalId ? CODE_PR_DOMAIN_ID : null),
    subjectExternalId: normalizedSubjectExternalId,
    revisionRef,
  });
  if (typedRow) {
    return { found: true, source: 'typed', row: typedRow };
  }

  const legacyRow = repo && prNumber ? getReviewRow(db, { repo, prNumber }) : null;
  if (!legacyRow) {
    return { found: false, source: null, row: null };
  }

  const legacyRevisionMatches = revisionRef
    && legacyRow.revision_ref
    && String(legacyRow.revision_ref) === String(revisionRef);
  if (legacyRevisionMatches || legacyRevisionProven) {
    return { found: true, source: 'legacy', row: legacyRow };
  }

  return {
    found: false,
    source: null,
    row: null,
    legacyRow,
    reason: 'legacy-row-unproven-revision',
  };
}

function hasReviewRowForSubject(db, options = {}) {
  return lookupReviewRowDualRead(db, options).found;
}

// Read just the PR-lifecycle columns the watcher's syncPRLifecycle
// keeps current. Used by the follow-up daemon to short-circuit work
// on PRs the operator has already merged or closed — no point
// spawning a remediation worker, posting a comment, or resetting
// the watcher row when the PR is no longer accepting changes.
//
// Returns null when no review row exists yet (e.g. a fresh repo or
// a job created before the watcher saw the PR). Callers should
// treat null as "proceed with existing behavior" — the merge gate
// is a positive opt-in, not a default-deny gate.
function readPRState(rootDir, { repo, prNumber }) {
  const db = openReviewStateDb(rootDir);
  try {
    ensureReviewStateSchema(db);
    const row = db
      .prepare('SELECT pr_state, merged_at, closed_at, labels_json FROM reviewed_prs WHERE repo = ? AND pr_number = ?')
      .get(repo, prNumber);
    if (!row) return null;
    let labels = [];
    try {
      const parsed = JSON.parse(row.labels_json || '[]');
      if (Array.isArray(parsed)) labels = parsed;
    } catch {
      labels = [];
    }
    return {
      prState: row.pr_state || 'open',
      mergedAt: row.merged_at || null,
      closedAt: row.closed_at || null,
      labels,
    };
  } finally {
    db.close();
  }
}

// GitHub returns PR state as `OPEN | CLOSED | MERGED`. Our mirror stores
// the lowercase form. Keep this map small and explicit so an unexpected
// value (future GitHub state, typo) surfaces as null instead of being
// silently coerced — callers fall back to the SQLite mirror in that case.
function normalizeGhPrState(rawState) {
  if (typeof rawState !== 'string') return null;
  const upper = rawState.toUpperCase();
  if (upper === 'OPEN') return 'open';
  if (upper === 'MERGED') return 'merged';
  if (upper === 'CLOSED') return 'closed';
  return null;
}

// Live GitHub PR-state lookup via `gh pr view`. Used by the follow-up
// daemon at the consume/reconcile decision points to close the race the
// SQLite mirror cannot: the watcher's syncPRLifecycle poll runs on its
// own cadence, so the mirror can lag GitHub by minutes. A merged or
// closed PR observed live here means the daemon should stop the job
// even if reviews.db still says `open`.
//
// Returns:
//   - { source: 'live', prState, mergedAt, closedAt, headSha } on a
//     successful lookup (mergedAt/closedAt/headSha may be null if
//     GitHub returns empty)
//   - null on any failure (gh missing, auth fail, network blip, weird
//     state value). Callers must treat null as "live lookup unavailable"
//     and fall back to the mirror — the gate degrades to its previous
//     behavior, never to "spawn anyway with no information".
async function fetchLivePRLifecycle({
  repo,
  prNumber,
  execFileImpl = execFileAsyncDefault,
  timeoutMs = loadAwareTimeoutMs(DEFAULT_LIVE_PR_LOOKUP_TIMEOUT_MS),
  signal,
  awaitThrottleImpl = awaitThrottleIfNeeded,
} = {}) {
  if (!repo || !prNumber) return null;
  let stdout;
  try {
    if (signal?.aborted) return null;
    // The lookup's gh subprocess inherits process.env; admit against that token.
    await awaitThrottleImpl('core', githubCredential({ env: process.env }));
    // A bounded caller may abandon this lookup during shared backoff.
    if (signal?.aborted) return null;
    const result = await meteredExecFile(execFileImpl,
      'gh',
      [
        'pr',
        'view',
        String(prNumber),
        '--repo',
        repo,
        '--json',
        'state,mergedAt,closedAt,labels,headRefOid',
      ],
      {
        maxBuffer: 1 * 1024 * 1024,
        timeout: timeoutMs,
        signal,
      }
    );
    stdout = result?.stdout;
  } catch {
    return null;
  }

  let parsed;
  try {
    parsed = JSON.parse(String(stdout || '').trim() || '{}');
  } catch {
    return null;
  }

  const prState = normalizeGhPrState(parsed.state);
  if (!prState) return null;

  return {
    source: 'live',
    prState,
    mergedAt: parsed.mergedAt || null,
    closedAt: parsed.closedAt || null,
    labels: Array.isArray(parsed.labels) ? parsed.labels : [],
    labelsKnown: Array.isArray(parsed.labels),
    headSha: parsed.headRefOid || null,
  };
}

// Persist a live lifecycle observation back to the SQLite mirror so the
// watcher's view of the PR matches what we just learned and other parts
// of the system (e.g. requestReviewRereview's pr_state guardrail) see a
// consistent picture. No-op when there's no review row yet — we don't
// fabricate one because the watcher owns row creation.
function persistPRStateToMirror(rootDir, { repo, prNumber, prState, mergedAt, closedAt, labels, headSha = null, db: dbOverride }) {
  if (prState !== 'merged' && prState !== 'closed' && prState !== 'open') return;
  const db = dbOverride || openReviewStateDb(rootDir);
  try {
    if (!dbOverride) ensureReviewStateSchema(db);
    const existing = db
      .prepare('SELECT id, labels_json FROM reviewed_prs WHERE repo = ? AND pr_number = ?')
      .get(repo, prNumber);
    if (!existing) return;

    if (prState === 'merged') {
      db.prepare(`UPDATE reviewed_prs
        SET terminal_sync_pending = (pr_state <> 'merged' OR terminal_sync_pending = 1),
            pr_state = 'merged', merged_at = COALESCE(?, merged_at), labels_json = COALESCE(?, labels_json)
        WHERE repo = ? AND pr_number = ?`).run(mergedAt || null, Array.isArray(labels) ? JSON.stringify(labels) : null, repo, prNumber);
    } else if (prState === 'closed') {
      db.prepare(`UPDATE reviewed_prs
        SET terminal_sync_pending = (pr_state = 'open' OR terminal_sync_pending = 1),
            pr_state = 'closed', closed_at = COALESCE(?, closed_at), labels_json = COALESCE(?, labels_json)
        WHERE repo = ? AND pr_number = ? AND pr_state <> 'merged'`).run(closedAt || null, Array.isArray(labels) ? JSON.stringify(labels) : null, repo, prNumber);
    } else {
      // Sibling lifecycle readers must not overwrite the last held snapshot
      // before watcher discovery has committed its release intent.
      if (headSha && Array.isArray(labels)) observeHoldRelease({ db, repo, prNumber, headSha, liveLabels: labels });
      else if (isOperatorHeld(existing.labels_json) && !isOperatorHeld(labels)) labels = null;
      const reopenFailedReviewResetCondition = `pr_state IN ('closed', 'merged')
                   AND review_status IN ('failed', 'failed-orphan')`;
      db.prepare(
        `UPDATE reviewed_prs
            SET pr_state = 'open',
                terminal_sync_pending = 0,
                merged_at = NULL,
                closed_at = NULL,
                labels_json = COALESCE(?, labels_json),
                ${buildReviewStateResetAssignments({ condition: reopenFailedReviewResetCondition })}
          WHERE repo = ?
            AND pr_number = ?`
      ).run(Array.isArray(labels) ? JSON.stringify(labels) : null, repo, prNumber);
    }
  } finally {
    if (!dbOverride) db.close();
  }
}

// Authoritative resolver for "what is this PR's current lifecycle state?"
// at consume/reconcile boundaries. Live lookup first; on success, the
// mirror is updated so the next tick (and requestReviewRereview's open-
// state guardrail) agree. On any live-lookup failure, falls back to the
// mirror via readPRState — degrades to the prior behavior rather than
// punching through with "open" when we have no information.
//
// Returns:
//   - { source: 'live' | 'mirror', prState, mergedAt, closedAt, labels } when we
//     have a state we trust (live succeeded, or mirror had a row)
//   - null when neither source returns information; callers treat this
//     as "proceed with existing behavior" because the gate is positive
//     opt-in, not default-deny.
async function resolvePRLifecycle(rootDir, {
  repo,
  prNumber,
  execFileImpl = execFileAsyncDefault,
  liveLookupTimeoutMs = loadAwareTimeoutMs(DEFAULT_LIVE_PR_LOOKUP_TIMEOUT_MS),
} = {}) {
  const live = await fetchLivePRLifecycle({
    repo,
    prNumber,
    execFileImpl,
    timeoutMs: liveLookupTimeoutMs,
  });
  if (live) {
    try {
      persistPRStateToMirror(rootDir, {
        repo,
        prNumber,
        prState: live.prState,
        mergedAt: live.mergedAt,
        closedAt: live.closedAt,
        labels: live.labelsKnown === false ? null : live.labels,
        headSha: live.headSha,
      });
    } catch {
      // Persisting back to the mirror is best-effort. If the DB is
      // momentarily locked or unwritable, the live result is still the
      // truth callers need to act on — the next tick will refresh the
      // mirror anyway.
    }
    return live;
  }

  let cached;
  try {
    cached = readPRState(rootDir, { repo, prNumber });
  } catch {
    cached = null;
  }
  if (!cached) return null;
  return { source: 'mirror', ...cached };
}

// Shared by review admission and ownerless recovery. Recovery reads the existing
// store without creating or migrating it, before reserving a recovery attempt.
export function hasSettledCommentOnlyVerdict(rootDir, {
  repo, prNumber, headSha, db = null, automaticMalformedRecovery = false,
}, logger = console) {
  let ownedDb;
  try {
    const dbPath = join(rootDir, 'data', 'reviews.db');
    if (!db && existsSync(dbPath)) {
      ownedDb = new Database(dbPath, { readonly: true, fileMustExist: true, timeout: DEFAULT_BUSY_TIMEOUT_MS });
      db = ownedDb;
    }
    let settledBodies = [];
    try {
      settledBodies = db ? db.prepare(
        `SELECT verdict, body_md FROM reviewer_passes
          WHERE repo = ? AND pr_number = ? AND head_sha = ?
            AND pass_kind IN ('first-pass', 'rereview')
            AND status = 'completed'`
      ).all(repo, prNumber, headSha) : [];
    } catch (error) {
      logger.warn?.(`[review-state] Cannot read settled review passes for ${repo}#${prNumber}@${headSha}: ${error.message}`);
    }
    return settledBodies.some((pass) =>
      (pass.verdict === 'comment-only' ||
      (pass.body_md && normalizeEffectiveReviewVerdict(pass.body_md) === 'comment-only'))
      && !(automaticMalformedRecovery && parseReviewFindings(pass.body_md).findingsCount === null)
    ) || (!automaticMalformedRecovery && hasSettledCommentOnlyReviewHead(rootDir, { repo, prNumber, headSha }, logger));
  } finally { ownedDb?.close(); }
}

function buildBlockedRereviewResult(reason, reviewRow = null, extra = {}) {
  return {
    triggered: false,
    status: 'blocked',
    reason,
    reviewRow,
    ...extra,
  };
}

export function conflictingRereviewOwner(row, headSha) {
  if (!headSha || row?.review_status !== REREVIEW_CI_BLOCKED_STATUS || row.pr_state !== 'open'
    || row.reviewer_head_sha !== headSha) return null;
  return /^\[head-conflicting\] (remediator|hammer)$/.exec(row.failure_message || '')?.[1] || null;
}

export function queuePrimaryReversalReview({ rootDir, repo, prNumber, headSha, db, context, postFixReason, logger }) {
  return requestReviewRereview({ rootDir, repo, prNumber, db, targetRevisionRef: headSha,
    preserveBudgets: true, reason: `system-orphan-head-review:${headSha}${postFixReason ? ` ${postFixReason}` : ''}`, logger,
    explicitReviewRequest: { ...primaryReversalReviewRequest(headSha), context } });
}

const HAMMER_BUDGET_TICKET_CHANGED = Symbol('hammer-budget-ticket-changed');

function requestReviewRereview({
  rootDir,
  repo,
  prNumber,
  requestedAt = new Date().toISOString(),
  reason,
  targetRevisionRef = null,
  allowFastMergeSkipped = false,
  db: dbOverride = null,
  logger = console,
  expectedFailedHead = null,
  expectedPostedAt = null,
  automaticMalformedRecovery = false,
  automaticWithheldHeadRecovery = false,
  preserveBudgets = false,
  ownerlessRecovery = false,
  inTransaction = false,
  reviewerFamily = null,
  explicitReviewRequest = null,
  conflictResolved = false,
  hammerBudget = null,
}) {
  if (reviewerFamily !== null && !['claude', 'codex', 'gemini'].includes(reviewerFamily)) throw new Error('invalid reviewer family');
  const db = dbOverride || openReviewStateDb(rootDir);
  const normalizedTargetRevisionRef = String(targetRevisionRef || '').trim() || null;

  try {
    if (!dbOverride) {
      ensureReviewStateSchema(db);
    }

    if (!inTransaction) {
      const hammerHandoff = explicitReviewRequest?.actor === 'hammer-review-handoff'
        && isPrimaryReversalReviewIntent(explicitReviewRequest, normalizedTargetRevisionRef);
      const requestLocked = db.transaction(budget => requestReviewRereview({
        rootDir, repo, prNumber, requestedAt, reason, targetRevisionRef,
        allowFastMergeSkipped, db, logger, expectedFailedHead, expectedPostedAt, automaticMalformedRecovery, automaticWithheldHeadRecovery, preserveBudgets, ownerlessRecovery, reviewerFamily, explicitReviewRequest, conflictResolved,
        inTransaction: true, hammerBudget: budget,
      }));
      for (let attempt = 0; attempt < 3; attempt += 1) {
        let budget = null;
        if (hammerHandoff) {
          const ticket = getReviewRow(db, { repo, prNumber })?.linear_ticket;
          const ledger = summarizePRRemediationLedger(rootDir, { repo, prNumber });
          const { roundBudget } = resolveRoundBudgetForJob({
            linearTicketId: ticket, riskClass: ledger.latestRiskClass,
          }, { rootDir });
          budget = { ticket, cap: resolveMaxRemediationRounds({ roundBudget, latestMaxRounds: ledger.latestMaxRounds }) };
        }
        const result = requestLocked.immediate(budget);
        if (result !== HAMMER_BUDGET_TICKET_CHANGED) return result;
      }
      return buildBlockedRereviewResult('hammer-budget-ticket-changed', getReviewRow(db, { repo, prNumber }), { retryable: true });
    }

    // A settled Comment only verdict owns this head even if a different
    // reviewer model later asks for a pass. The review row is one-per-PR, so
    // resetting it here would let that pass overwrite the terminal verdict.
    // Read the captured pass body, not the mutable row's reviewer label.
    const currentRow = getReviewRow(db, { repo, prNumber });
    const park = readHammerReviewPark({ db, repo, prNumber });
    // GitHub label events have whole-second resolution.
    if (park && !(Date.parse(explicitReviewRequest?.operatorLabelAppliedAt) >= Math.floor(Date.parse(park.requested_at) / 1000) * 1000)) {
      return buildBlockedRereviewResult(HAMMER_REVIEW_CYCLE_PARKED, currentRow);
    }
    const rebaseOwner = conflictingRereviewOwner(currentRow, normalizedTargetRevisionRef || currentRow?.revision_ref);
    if (rebaseOwner && !conflictResolved) {
      return buildBlockedRereviewResult('head-conflicting', currentRow, { rebaseOwner });
    }
    if (expectedPostedAt && (currentRow?.review_status !== 'posted' || currentRow.posted_at !== expectedPostedAt
      || currentRow.reviewer_head_sha !== normalizedTargetRevisionRef
      || (currentRow.revision_ref && currentRow.revision_ref !== normalizedTargetRevisionRef))) {
      return buildBlockedRereviewResult('posted-review-changed', currentRow);
    }
    if (explicitReviewRequest) {
      if (!normalizedTargetRevisionRef || !explicitReviewRequest.requestId || !explicitReviewRequest.actor
          || !Number.isFinite(Date.parse(requestedAt))) {
        return buildBlockedRereviewResult('invalid-explicit-review-request', currentRow);
      }
      let receipt = findExplicitReviewRequest(db, { repo, prNumber, requestId: explicitReviewRequest.requestId });
      if (receipt) {
        if (receipt.head_sha !== normalizedTargetRevisionRef || receipt.actor !== explicitReviewRequest.actor) {
          return buildBlockedRereviewResult('explicit-review-request-identity-mismatch', currentRow);
        }
        if (receipt.state === 'coalesced') receipt = findExplicitReviewRequest(db, {
          repo, prNumber, requestId: receipt.reason.slice('coalesced:'.length),
        });
        return {
          triggered: false,
          status: receipt.state === 'pending' ? 'already-pending' : 'blocked',
          reason: `explicit-review-request-${receipt.state}`,
          reviewRow: currentRow,
          explicitReviewIntent: receipt,
        };
      }
    }
    const acceptExplicitRequest = result => {
      if (!explicitReviewRequest) return result;
      let reviewContext;
      if (park) {
        reviewContext = { headSha: normalizedTargetRevisionRef, unavailable: true };
        if (park.head_sha === normalizedTargetRevisionRef && park.context_json) {
          try {
            const saved = JSON.parse(park.context_json);
            if (saved?.headSha === normalizedTargetRevisionRef
              && (saved.unavailable === true || Array.isArray(saved.removed) || Array.isArray(saved.regions))) {
              reviewContext = saved;
            }
          } catch {
            // The operator can release the park even if its comparison context is corrupt.
          }
        }
      }
      const intent = recordExplicitReviewIntent(db, { repo, prNumber, headSha: normalizedTargetRevisionRef,
        ...explicitReviewRequest, requestedAt,
        ...(park && { context: { ...reviewContext,
          reviewedHead: reviewContext.reviewedHead || currentRow?.reviewer_head_sha,
          hammerParkRelease: true } }) });
      if (park) releaseHammerReviewPark(db, park, requestedAt);
      return { ...result, explicitReviewIntent: intent };
    };
    // A claim exists before its child has a PGID/start timestamp. Only the
    // claim's settlement or lease reconciliation can release it; absence of a
    // process is not proof that ownerless recovery may erase the claim.
    if (preserveBudgets && /^(tenure-independent-review|post-fix-review): /.test(reason || '')
      && currentRow?.review_status === 'posted' && currentRow.reviewer_head_sha === normalizedTargetRevisionRef) {
      return { triggered: false, status: 'blocked', reason: 'review-already-posted', reviewRow: currentRow };
    }
    if (currentRow?.review_status === 'reviewing') {
      return buildBlockedRereviewResult('review-in-flight', currentRow);
    }
    const primaryReversalRequest = isPrimaryReversalReviewIntent(explicitReviewRequest, normalizedTargetRevisionRef);
    if (primaryReversalRequest) {
      if (currentRow?.pr_state !== 'open' || explicitReviewRequest.context?.headSha !== normalizedTargetRevisionRef) {
        return buildBlockedRereviewResult('primary-reversal-review-not-actionable', currentRow);
      }
      if (currentRow.review_status === 'posted' && currentRow.reviewer_head_sha === normalizedTargetRevisionRef) {
        return buildBlockedRereviewResult('exact-head-review-already-posted', currentRow);
      }
      if (explicitReviewRequest.actor === 'hammer-review-handoff') {
        // If the row switched tickets while reading the filesystem, resolve
        // the new ticket's budget outside the write transaction.
        if (!hammerBudget) throw new Error('hammer review handoff requires a prepared budget');
        if (hammerBudget.ticket !== currentRow.linear_ticket) return HAMMER_BUDGET_TICKET_CHANGED;
        if (parkOverBudgetHammerReview(db, { repo, prNumber, headSha: normalizedTargetRevisionRef, requestedAt,
          cap: hammerBudget.cap,
          context: explicitReviewRequest.context })) {
          return buildBlockedRereviewResult(HAMMER_REVIEW_CYCLE_PARKED, currentRow);
        }
      }
      if (['pending', 'pending-upstream', 'ci-blocked'].includes(currentRow.review_status) && currentRow.revision_ref === normalizedTargetRevisionRef) {
        return acceptExplicitRequest({ triggered: false, status: 'already-pending', reason: 'review-already-pending', reviewRow: currentRow });
      }
    }
    const workerCompletionRequest = isRemediationReviewIntent(explicitReviewRequest);
    if (workerCompletionRequest && currentRow?.pr_state === 'open'
      && currentRow.revision_ref === normalizedTargetRevisionRef
      && ['pending', 'pending-upstream', 'ci-blocked'].includes(currentRow.review_status)
      && priorityReviewIntent(pendingExplicitReviewIntent(db, { repo, prNumber, headSha: normalizedTargetRevisionRef }))) {
      return acceptExplicitRequest({ triggered: false, status: 'already-pending',
        reason: 'review-already-pending', reviewRow: currentRow });
    }
    // The reply reason is worker-authored text. Only the validated operator
    // path can install an operator marker on the review row.
    if (workerCompletionRequest && reason && !(preserveBudgets && /^(tenure-independent-review|post-fix-review): /.test(reason))) {
      reason = `Remediation reply: ${reason}`;
    }
    const operatorRequestedRereview = isExplicitOperatorRetriggerReason(reason);
    const targetHead = normalizedTargetRevisionRef;
    const handoffReview = targetHead && hammerHandoffReviewBypass({
      db, rootDir, repo, prNumber, headSha: targetHead,
      row: { revision_ref: targetHead, rereview_requested_at: requestedAt, rereview_reason: reason },
    });
    if (targetHead && !operatorRequestedRereview && !handoffReview && !primaryReversalRequest) {
      if (hasSettledCommentOnlyVerdict(rootDir, {
        repo, prNumber, headSha: targetHead, db, automaticMalformedRecovery,
      }, logger)) {
        logger.warn?.(`[review-state] Refusing re-review for ${repo}#${prNumber}@${targetHead}: settled comment-only verdict`);
        return buildBlockedRereviewResult('comment-only-verdict-settled', currentRow);
      }
    }
    if (targetHead && !operatorRequestedRereview && !handoffReview && !primaryReversalRequest && !ownerlessRecovery &&
        hasCommentOnlyFinalRoundPush(rootDir, { repo, prNumber, headSha: targetHead }, logger)) {
      logger.warn?.(`[review-state] Refusing re-review for ${repo}#${prNumber}: comment-only final round completed`);
      return buildBlockedRereviewResult('comment-only-final-round-completed', currentRow);
    }
    if (targetHead && !operatorRequestedRereview && !handoffReview && !primaryReversalRequest && !ownerlessRecovery && !automaticWithheldHeadRecovery &&
        hasUnprovenCommentOnlyFinalRoundHead(rootDir, { repo, prNumber, headSha: targetHead }, logger)) {
      logger.warn?.(`[review-state] Refusing re-review for ${repo}#${prNumber}: unproven comment-only final-round push`);
      return buildBlockedRereviewResult('comment-only-final-round-push-unproven', currentRow);
    }

    // Single compare-and-swap UPDATE with the eligibility predicate
    // baked in. The previous SELECT-then-UPDATE shape had a
    // cross-process race: between reading `review_status` and
    // performing the unconditional UPDATE, the watcher could claim
    // the row (flipping it to `'reviewing'`). The unconditional UPDATE
    // would then overwrite the live claim back to `'pending'`,
    // recreating the duplicate-spawn race the watcher's in-flight
    // claim was introduced to prevent.
    //
    // The CAS below refuses to reset:
    //   - `'reviewing'` — the watcher has an active reviewer subprocess.
    //     The recovery path is letting the watcher restart and run
    //     reconcileOrphanedReviewing, which reattaches, recovers a
    //     posted review, or moves the row to a retryable/sticky failure
    //     according to the durable reviewer handle.
    //   - `'malformed'` — terminal; not a runtime-recoverable state.
    //   - `'pending'` — already armed for review; no reset needed.
    //
    // Any non-matching row is then re-read to classify why the CAS
    // failed (so callers get the same blocked-reason taxonomy as
    // before). The classification read happens AFTER the UPDATE, so a
    // racing claim can no longer slip in between the check and the
    // mutation.
    const allowedPrStatePredicate = allowFastMergeSkipped
      ? "pr_state IN ('open', 'fast_merge_skipped')"
      : "pr_state = 'open'";
    const resetParams = [];
    if (normalizedTargetRevisionRef) {
      resetParams.push(normalizedTargetRevisionRef);
    }
    if (reviewerFamily) resetParams.push(reviewerFamily);
    resetParams.push(
      requestedAt,
      reason || 'Re-review requested from remediation reply.',
      repo,
      prNumber
    );

    const updateResult = db.prepare(
      `UPDATE reviewed_prs
         SET pr_state = 'open',
             ${normalizedTargetRevisionRef ? 'revision_ref = ?,' : ''}
             ${reviewerFamily ? 'reviewer = ?,' : ''}
             ${buildReviewStateResetAssignments({
               overrides: {
                 review_attempts: ownerlessRecovery || (expectedFailedHead && !preserveBudgets) ? '0' : 'review_attempts',
                 ...(preserveBudgets ? {
                   infra_auto_recover_attempts: 'infra_auto_recover_attempts',
                   review_population_retry_attempts: 'review_population_retry_attempts',
                   review_population_retry_last_at: 'review_population_retry_last_at',
                   review_population_retry_head_sha: 'review_population_retry_head_sha',
                 } : {}),
                 last_attempted_at: 'last_attempted_at',
                 rereview_requested_at: '?',
                 rereview_reason: '?',
               },
             })}
       WHERE repo = ?
         AND pr_number = ?
         AND ${allowedPrStatePredicate}
         AND review_status NOT IN ('reviewing', 'malformed', 'unroutable-bot-author', 'argus-security-queued'${ownerlessRecovery ? '' : ", 'pending'"})
         ${expectedFailedHead ? "AND review_status = 'failed' AND reviewer_head_sha = ?" : ''}`
    ).run(...resetParams, ...(expectedFailedHead ? [expectedFailedHead] : []));

    if (updateResult.changes === 1) {
      if (currentRow?.review_status === 'failed') {
        db.prepare(`INSERT INTO review_failure_archive
          (repo, pr_number, archived_at, reason, row_json) VALUES (?, ?, ?, ?, ?)`)
          .run(repo, prNumber, requestedAt, reason || 'Re-review requested', JSON.stringify(currentRow));
        // Bound diagnostics to 90 days and the newest 100 failures per PR.
        // Pruning is atomic with the archive write and row reset.
        db.prepare(`DELETE FROM review_failure_archive
          WHERE archived_at < strftime('%Y-%m-%dT%H:%M:%fZ', ?, '-90 days')`)
          .run(requestedAt);
        db.prepare(`DELETE FROM review_failure_archive
          WHERE repo = ? AND pr_number = ? AND id NOT IN (
            SELECT id FROM review_failure_archive
            WHERE repo = ? AND pr_number = ? ORDER BY id DESC LIMIT 100
          )`).run(repo, prNumber, repo, prNumber);
      }
      return acceptExplicitRequest({
        triggered: true,
        status: 'pending',
        reason: 'review-status-reset',
        reviewRow: getReviewRow(db, { repo, prNumber }),
      });
    }

    // CAS lost. Read the row and classify why so the caller gets a
    // useful blocked-reason instead of a generic failure. The order
    // of the checks below mirrors the pre-CAS implementation so
    // reasons stay backward-compatible with existing callers
    // (reconcile path, retrigger-review CLI, comment renderer).
    let reviewRow = getReviewRow(db, { repo, prNumber });
    if (!reviewRow) {
      return buildBlockedRereviewResult('review-row-missing');
    }
    if (reviewRow.review_status === 'malformed') {
      return buildBlockedRereviewResult('malformed-title-terminal', reviewRow);
    }
    // ASR-04: a re-review request is a request to run the ADVERSARIAL reviewer
    // again, and these two rows are exactly the rows no adversarial reviewer can
    // be resolved for — the title carries no worker prefix and never will. The
    // reset is refused for the same reason it always was; only the reason string
    // changes, so a caller can tell "Argus owns this" from "this was dropped".
    // Re-running the SECURITY review is a different verb: a new head re-enqueues
    // it automatically, which is the whole head-scoped contract in ASR-03.
    if (reviewRow.review_status === 'argus-security-queued') {
      return buildBlockedRereviewResult('argus-security-queued', reviewRow);
    }
    if (reviewRow.review_status === 'unroutable-bot-author') {
      return buildBlockedRereviewResult('unroutable-bot-terminal', reviewRow);
    }
    if (reviewRow.review_status === 'reviewing') {
      return buildBlockedRereviewResult('review-in-flight', reviewRow);
    }
    if (reviewRow.pr_state !== 'open') {
      return buildBlockedRereviewResult('pr-not-open', reviewRow);
    }
    if (reviewRow.review_status === 'pending') {
      const normalizedReason = reason || 'Re-review requested from remediation reply.';
      // Reuse the genuine operator classification above; automatic recovery can
      // record a moved-head request but cannot reset an already pending head.
      const currentRevisionRef = String(reviewRow.revision_ref || reviewRow.reviewer_head_sha || '');
      const pendingRevisionRefMoved =
        normalizedTargetRevisionRef &&
        currentRevisionRef !== normalizedTargetRevisionRef;
      if (operatorRequestedRereview || (explicitReviewRequest && !workerCompletionRequest) || pendingRevisionRefMoved) {
        const pendingAssignments = [
          // RCA 2026-08-17: a lease-released row whose head/revision moved is
          // a legitimate fresh review and must not inherit the poisoned attempt
          // budget from the previous commit. Key this on the revision move, not
          // on which release statement happened to leave reviewer handle fields.
          // A tenure review explicitly retains its bounded PR-wide budgets.
          ...(pendingRevisionRefMoved && !preserveBudgets ? ['review_attempts = 0', 'last_attempted_at = NULL'] : []),
          'posted_at = NULL',
          'failed_at = NULL',
          'failure_message = NULL',
          'reviewer_session_uuid = NULL',
          'reviewer_pgid = NULL',
          'reviewer_started_at = NULL',
          'reviewer_head_sha = NULL',
          'reviewer_timeout_ms = NULL',
          'reviewer_lease_expires_at = NULL',
          'quota_reset_at_utc = NULL',
          ...(!preserveBudgets ? [
            'infra_auto_recover_attempts = 0',
            'review_population_retry_attempts = 0',
            'review_population_retry_last_at = NULL',
            'review_population_retry_head_sha = NULL',
          ] : []),
        ];
        const pendingParams = [];
        // REVIEWAGE-02: a moved head starts a new admission wait. Same-head
        // polling must retain the durable timestamp rather than restarting it.
        // Discovery time (reviewed_at) remains the TTM/latency history anchor.
        if (pendingRevisionRefMoved) {
          pendingAssignments.push('head_wait_started_at = ?');
          pendingParams.push(requestedAt);
        }
        if (normalizedTargetRevisionRef) {
          pendingAssignments.push('revision_ref = ?');
          pendingParams.push(normalizedTargetRevisionRef);
        }
        if (operatorRequestedRereview && !pendingRevisionRefMoved) {
          pendingAssignments.push('head_wait_started_at = NULL');
        }
        if (operatorRequestedRereview || explicitReviewRequest || automaticWithheldHeadRecovery || ownerlessRecovery) {
          pendingAssignments.push('rereview_requested_at = ?');
          pendingAssignments.push('rereview_reason = ?');
          pendingParams.push(requestedAt, normalizedReason);
        } else {
          pendingAssignments.push('rereview_requested_at = NULL');
          pendingAssignments.push('rereview_reason = NULL');
        }
        pendingParams.push(repo, prNumber);
        db.prepare(
          `UPDATE reviewed_prs
              SET ${pendingAssignments.join(',\n                  ')}
            WHERE repo = ?
              AND pr_number = ?
              AND pr_state = 'open'
              AND review_status = 'pending'`
        ).run(...pendingParams);
        reviewRow = getReviewRow(db, { repo, prNumber });
      }
      return acceptExplicitRequest({
        triggered: false,
        status: 'already-pending',
        reason: 'review-already-pending',
        reviewRow,
      });
    }
    // Defensive: this branch is unreachable today (every status the
    // CAS rejects is enumerated above), but if a future review_status
    // value is added without updating the CAS predicate, surface it
    // here instead of silently returning success.
    return buildBlockedRereviewResult('rereview-cas-no-match', reviewRow);
  } finally {
    if (!dbOverride) {
      db.close();
    }
  }
}

function forceResetReviewToPending({
  rootDir,
  repo,
  prNumber,
  requestedAt = new Date().toISOString(),
  reason = 'Explicit operator re-review reset.',
  expectedReviewStatus = 'reviewing',
  expectedReviewerSessionUuid = null,
  expectedReviewerPgid = null,
  reviewerExitConfirmed = false,
  db: dbOverride = null,
} = {}) {
  const db = dbOverride || openReviewStateDb(rootDir);
  try {
    if (!dbOverride) {
      ensureReviewStateSchema(db);
    }

    if (expectedReviewStatus === 'reviewing' && !reviewerExitConfirmed) {
      return { reset: false, reason: 'review-in-flight', reviewRow: getReviewRow(db, { repo, prNumber }) };
    }

    const sessionGuard = expectedReviewerSessionUuid === null
      ? 'reviewer_session_uuid IS NULL'
      : 'reviewer_session_uuid = ?';
    const pgidGuard = expectedReviewerPgid === null
      ? 'reviewer_pgid IS NULL'
      : 'reviewer_pgid = ?';
    const params = [
      requestedAt,
      reason,
      repo,
      prNumber,
      expectedReviewStatus,
    ];
    if (expectedReviewerSessionUuid !== null) {
      params.push(expectedReviewerSessionUuid);
    }
    if (expectedReviewerPgid !== null) {
      params.push(expectedReviewerPgid);
    }

    const resetTransaction = db.transaction(() => {
      const updateResult = db.prepare(
        `UPDATE reviewed_prs
            SET pr_state = 'open',
                ${buildReviewStateResetAssignments({
                  overrides: {
                    review_attempts: 'review_attempts',
                    last_attempted_at: 'last_attempted_at',
                    rereview_requested_at: '?',
                    rereview_reason: '?',
                  },
                })}
          WHERE repo = ?
            AND pr_number = ?
            AND pr_state = 'open'
            AND review_status = ?
            AND ${sessionGuard}
            AND ${pgidGuard}`
      ).run(...params);

      let abandonedReviewerPasses = 0;
      if (updateResult.changes === 1 && expectedReviewerSessionUuid !== null) {
        const passRows = db.prepare(
          `SELECT pass_id, metadata_json
             FROM reviewer_passes
            WHERE repo = ?
              AND pr_number = ?
              AND status = 'running'
              AND ended_at IS NULL`
        ).all(repo, prNumber);
        const updatePass = db.prepare(
          `UPDATE reviewer_passes
              SET status = 'abandoned',
                  ended_at = ?,
                  metadata_json = ?
            WHERE pass_id = ?
              AND status = 'running'
              AND ended_at IS NULL`
        );
        for (const passRow of passRows) {
          let metadata = {};
          try {
            const parsed = JSON.parse(passRow.metadata_json || '{}');
            metadata = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
          } catch {
            metadata = {};
          }
          if (metadata.reviewerSessionUuid !== expectedReviewerSessionUuid) {
            continue;
          }
          const passUpdate = updatePass.run(
            requestedAt,
            JSON.stringify({
              ...metadata,
              activeReviewReset: {
                resetAt: requestedAt,
                reason: 'force-reset-review-to-pending',
              },
            }),
            passRow.pass_id
          );
          abandonedReviewerPasses += passUpdate.changes;
        }
      }
      return { updateResult, abandonedReviewerPasses };
    });

    const { updateResult, abandonedReviewerPasses } = resetTransaction();

    if (updateResult.changes === 1) {
      return {
        reset: true,
        reason: 'review-status-reset',
        abandonedReviewerPasses,
        reviewRow: getReviewRow(db, { repo, prNumber }),
      };
    }

    return {
      reset: false,
      reason: 'reset-guard-no-match',
      reviewRow: getReviewRow(db, { repo, prNumber }),
    };
  } finally {
    if (!dbOverride) {
      db.close();
    }
  }
}

export {
  REVIEW_STATE_SCHEMA_VERSION,
  SETTLED_EMPTY_RESCRAPE_AFTER_MS,
  ensureReviewStateSchema,
  listPendingMergeCloseouts,
  openReviewStateDb,
  readLatestCompletedReviewerPassEndedAt,
  readReviewerPassLogins,
  recordMergeCloseout,
  recordMergeCloseoutScrapeFailure,
  forceResetReviewToPending,
  getReviewRow,
  getReviewRowBySubjectIdentity,
  lookupReviewRowDualRead,
  hasReviewRowForSubject,
  readPRState,
  fetchLivePRLifecycle,
  persistPRStateToMirror,
  recordReviewLatencyEvent,
  resolvePRLifecycle,
  requestReviewRereview,
};
