import { SQL_COUNT_HELD_OPEN_PRS } from './operator-hold-labels.mjs';
// review-state-db.mjs — shared review-state SQLite handle + prepared statements.
//
// ARC-18: extracted verbatim from watcher.mjs. This module owns the single
// process-wide review-state `db` handle and every prepared statement built
// against it, in the original declaration order. watcher.mjs (and later
// stmt-coupled extractions) import these handles back. This module MUST NEVER
// call db.close(); the handle lives for the process lifetime, exactly as the
// original module-level watcher handle did.

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ensureReviewStateSchema, openReviewStateDb } from './review-state.mjs';
import { CODE_PR_DOMAIN_ID } from './identity-shapes.mjs';
import {
  parseReviewerPassTimestampMs,
  REVIEWER_PASS_GENUINE_POSTED_REVIEW_WHERE_SQL,
  REVIEWER_PASS_NORMALIZED_POSTED_AT_SQL,
  REVIEWER_PASS_POSTED_AT_SOURCE_SQL,
} from './reviewer-pass-posted-review-sql.mjs';
import { withSqliteBusyRetrySync } from './sqlite-busy-retry.mjs';
import {
  BACKFILL_UNROUTABLE_BOT_TO_ARGUS_QUEUED_SQL,
  DRAFT_DISCOVERY_WAIT,
  MARK_ARGUS_SECURITY_QUEUED_SQL,
  RECORD_ARGUS_CLASSIFIED_HEAD_SQL,
  SELECT_OPEN_UNROUTABLE_BOT_ROWS_SQL,
  UPDATE_REVIEW_ROUTING_SQL,
  SQL_COUNT_OPEN_AWAITING_FIRST_PASS_REVIEW,
  SQL_COUNT_OPEN_AWAITING_REREVIEW,
  SQL_COUNT_OPEN_AWAITING_REVIEW,
  SQL_HAS_COMPLETED_REVIEW_FOR_PR,
  SQL_HAS_GENUINE_POSTED_REVIEW_FOR_PR,
  prepareFinalizePendingTerminalFailure,
  prepareReleaseReviewerClaim,
  prepareReleaseLegacyStaleReviewerClaim,
  prepareMarkPosted,
  prepareMarkClaimFailed,
  prepareMarkSizeRetry,
  prepareReleaseUnsettledPostedReview,
  prepareMarkInfraAutoRecoveryAttemptStarted,
  prepareMarkReviewPopulationRetryAttemptStarted,
  prepareMarkUnknownFailureRetryAttemptStarted,
  prepareReviewRowInTerminalFailureState,
  prepareMarkDaemonBounceRecoveryAttemptStarted,
  prepareMarkTokenRefreshRecoveryAttemptStarted,
  prepareMarkAttemptStarted,
  prepareMarkMergedPendingReviewSkipped,
  prepareMarkReviewerCredentialOutage,
  prepareMarkTokenRefreshHold,
  preparePromoteReviewerCredentialOutage,
  prepareMarkRereviewCiBlocked,
  prepareMarkRereviewCiBlockedRecheck,
  prepareRearmReviewerCredentialOutage,
  prepareMarkReviewerCommandFailedRecoveredPosted,
  sqlSumReviewerPassSpendSince,
} from './review-state-statements.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export const db = openReviewStateDb(ROOT);
// The schema bootstrap is the first write this process makes, and it runs at
// module-import time — before any caller can catch it. An unretried SQLITE_BUSY
// here kills the importing process outright with a bare SqliteError: no fatal
// config banner, no recovery, just a dead watcher. Any concurrent holder of
// data/reviews.db (another watcher, a CLI, a sibling test process) can win the
// lock for longer than the connection's busy_timeout, so retry on busy exactly
// as every other write path in this repo already does.
withSqliteBusyRetrySync(() => ensureReviewStateSchema(db), {
  label: 'review-state-schema-bootstrap',
});

export const stmtGetReviewRow = db.prepare(
  'SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
);
export const stmtGetLatestPostedReviewBody = db.prepare(
  `SELECT body_md
     FROM reviewer_passes
    WHERE repo = ?
      AND pr_number = ?
      AND pass_kind IN ('first-pass', 'rereview')
      AND body_md IS NOT NULL
    ORDER BY attempt_number DESC, pass_id DESC
    LIMIT 1`
);
export const stmtCreateReviewRow = db.prepare(
  `INSERT OR IGNORE INTO reviewed_prs (
     repo, pr_number, domain_id, subject_external_id, revision_ref,
     reviewed_at, reviewer, pr_state, linear_ticket, review_status,
     review_attempts, labels_json
   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
);
// An empty reviewer records discovery before routing and keeps the row out of
// durable reviewer refill until the watcher selects a route.
export const stmtRecordReviewDiscoveryWait = db.prepare(
  `INSERT INTO reviewed_prs (
     repo, pr_number, domain_id, subject_external_id, revision_ref,
     reviewed_at, reviewer, pr_state, linear_ticket, review_status,
     review_attempts, labels_json, failure_message, is_draft
   ) VALUES (@repo, @prNumber, @domainId, @subjectId, @head, @now, '', 'open',
     @ticket, 'pending', 0, @labels, @reason, @draft)
   ON CONFLICT(repo, pr_number) DO UPDATE SET revision_ref = excluded.revision_ref,
     failure_message = excluded.failure_message, is_draft = excluded.is_draft
   WHERE reviewed_prs.domain_id = excluded.domain_id
     AND reviewed_prs.pr_state = 'open' AND reviewed_prs.review_status = 'pending'
     AND reviewed_prs.reviewer = '' AND reviewed_prs.rereview_requested_at IS NULL
     AND (reviewed_prs.revision_ref IS NOT excluded.revision_ref
       OR reviewed_prs.failure_message IS NOT excluded.failure_message
       OR reviewed_prs.is_draft IS NOT excluded.is_draft)`
);
export const stmtObserveReviewDraft = db.prepare(
  `UPDATE reviewed_prs SET is_draft = @draft,
     failure_message = CASE WHEN @draft = 0 AND failure_message = '${DRAFT_DISCOVERY_WAIT}'
                            THEN NULL ELSE failure_message END
   WHERE repo = @repo AND pr_number = @prNumber AND COALESCE(domain_id, '${CODE_PR_DOMAIN_ID}') = @domainId
     AND (is_draft IS NOT @draft OR (@draft = 0 AND failure_message = '${DRAFT_DISCOVERY_WAIT}'))`
);
export const stmtAssignDiscoveredReviewer = db.prepare(
  `UPDATE reviewed_prs SET reviewer = ?, failure_message = NULL,
     revision_ref = CASE WHEN rereview_requested_at IS NULL THEN ? ELSE revision_ref END,
     labels_json = COALESCE(?, labels_json)
   WHERE repo = ? AND pr_number = ? AND domain_id = ?
     AND pr_state = 'open' AND review_status = 'pending' AND reviewer = ''`
);
export const stmtCreateFastMergeSkippedReviewRow = db.prepare(
  `INSERT INTO reviewed_prs (
     repo, pr_number, domain_id, subject_external_id, revision_ref,
     reviewed_at, reviewer, pr_state, linear_ticket, review_status,
     review_attempts, labels_json, fast_merge_authorized_head_sha,
     fast_merge_audit_status, fast_merge_audit_payload_json, fast_merge_audit_error
   ) VALUES (?, ?, ?, ?, ?, ?, ?, 'fast_merge_skipped', ?, 'fast_merge_skipped', 0, ?, ?, ?, ?, ?)
   ON CONFLICT(repo, pr_number) DO UPDATE SET revision_ref = excluded.revision_ref,
     reviewed_at = excluded.reviewed_at, reviewer = excluded.reviewer,
     pr_state = excluded.pr_state, review_status = excluded.review_status,
     labels_json = excluded.labels_json, failure_message = NULL,
     fast_merge_authorized_head_sha = excluded.fast_merge_authorized_head_sha,
     fast_merge_audit_status = excluded.fast_merge_audit_status,
     fast_merge_audit_payload_json = excluded.fast_merge_audit_payload_json,
     fast_merge_audit_error = excluded.fast_merge_audit_error
   WHERE reviewed_prs.domain_id = excluded.domain_id
     AND reviewed_prs.pr_state = 'open' AND reviewed_prs.review_status = 'pending'
     AND reviewed_prs.reviewer = '' AND reviewed_prs.rereview_requested_at IS NULL`
);
export const stmtUpdateReviewRouting = db.prepare(
  UPDATE_REVIEW_ROUTING_SQL
);
export const stmtUpdateReviewLabels = db.prepare(
  'UPDATE reviewed_prs SET labels_json = ? WHERE repo = ? AND pr_number = ?'
);
export const stmtUpdatePipelineStageStates = db.prepare(
  'UPDATE reviewed_prs SET pipeline_stage_states_json = ? WHERE repo = ? AND pr_number = ?'
);
export const stmtGetFastMergeSkippedPRs = db.prepare(
  "SELECT * FROM reviewed_prs WHERE pr_state = 'fast_merge_skipped' ORDER BY reviewed_at ASC, id ASC LIMIT ?"
);
export const stmtGetPendingFastMergeAudits = db.prepare(
  "SELECT * FROM reviewed_prs WHERE fast_merge_audit_status = 'pending' AND fast_merge_audit_payload_json IS NOT NULL ORDER BY reviewed_at ASC, id ASC LIMIT ?"
);

export const stmtMarkInfraAutoRecoveryAttemptStarted = prepareMarkInfraAutoRecoveryAttemptStarted(db);
export const stmtMarkDaemonBounceRecoveryAttemptStarted = prepareMarkDaemonBounceRecoveryAttemptStarted(db);
export const stmtMarkTokenRefreshRecoveryAttemptStarted = prepareMarkTokenRefreshRecoveryAttemptStarted(db);
export const stmtMarkReviewPopulationRetryAttemptStarted = prepareMarkReviewPopulationRetryAttemptStarted(db);
export const stmtMarkUnknownFailureRetryAttemptStarted = prepareMarkUnknownFailureRetryAttemptStarted(db);
export const stmtReviewRowInTerminalFailureState = prepareReviewRowInTerminalFailureState(db);
export const stmtMarkFastMergeAuditPending = db.prepare(
  "UPDATE reviewed_prs SET fast_merge_audit_status = 'pending', fast_merge_audit_payload_json = ?, fast_merge_audit_error = NULL WHERE repo = ? AND pr_number = ?"
);
export const stmtMarkFastMergeAuditWritten = db.prepare(
  "UPDATE reviewed_prs SET fast_merge_audit_status = 'written', fast_merge_audit_error = NULL WHERE repo = ? AND pr_number = ?"
);
export const stmtMarkFastMergeAuditError = db.prepare(
  "UPDATE reviewed_prs SET fast_merge_audit_status = 'pending', fast_merge_audit_error = ? WHERE repo = ? AND pr_number = ?"
);
export const stmtMarkMalformed = db.prepare(
  "UPDATE reviewed_prs SET reviewer = 'malformed-title', review_status = 'malformed', failure_message = ?, failed_at = ?, last_attempted_at = ?, review_attempts = review_attempts + 1 WHERE repo = ? AND pr_number = ?"
);
// MAL-01: a bot-authored PR carries no worker prefix by construction, so it is
// unroutable rather than malformed. Recording it under a distinct terminal status
// keeps the row (and its evidence) while stopping `review:malformed_pr_title`
// from asserting a defect no author can fix. Dependabot owns its own titles.
export const stmtMarkUnroutableBot = db.prepare(
  "UPDATE reviewed_prs SET reviewer = 'unroutable-bot-author', review_status = 'unroutable-bot-author', failure_message = ?, failed_at = ?, last_attempted_at = ?, review_attempts = review_attempts + 1 WHERE repo = ? AND pr_number = ?"
);
// ASR-04: the disposition that replaces the terminal write above.
//
// `unroutable-bot-author` was accurate about the lane and wrong about the PR:
// the lane could not route it, so the PR was recorded as finished. It was not
// finished, it was dropped (#909, #910 — 14 hours, no reviewer, no retry, no
// escalation). These rows say what is actually true: another reviewer owns it.
//
// The SQL itself lives in review-state-statements.mjs so tests bind to the
// production strings rather than to a re-typed copy.
export const stmtMarkArgusSecurityQueued = db.prepare(MARK_ARGUS_SECURITY_QUEUED_SQL);
export const stmtRecordArgusClassifiedHead = db.prepare(RECORD_ARGUS_CLASSIFIED_HEAD_SQL);
export const stmtSelectOpenUnroutableBotRows = db.prepare(SELECT_OPEN_UNROUTABLE_BOT_ROWS_SQL);
export const stmtBackfillUnroutableBotToArgusQueued = db.prepare(
  BACKFILL_UNROUTABLE_BOT_TO_ARGUS_QUEUED_SQL
);
// 'reviewing' is the durable in-progress claim: set BEFORE spawning
// the reviewer subprocess, replaced with 'posted' / 'failed' once the
// spawn resolves. If the watcher exits between these two updates
// (watchdog timeout, OOM kill, launchd restart), the row stays in
// 'reviewing' on disk — that is the operator-visible signal that a
// review subprocess was in flight when the parent died and may have
// posted a review the parent never recorded. On startup, the durable
// reviewer handle below lets reconcileReviewerSessions reattach to a
// still-live reviewer or recover a posted GitHub review before falling
// back to sticky operator action for legacy/anomalous rows.
// Compare-and-swap claim: only flip `pending` rows and expired
// `pending-upstream` backoff rows to
// `'reviewing'`. The unconditional UPDATE the previous version of this
// statement performed was safe under the in-process pollOnce
// serialization in this module, but did NOT close the cross-process
// race: if a second watcher instance (operator dev-mode launch racing
// launchd's KeepAlive, accidental double-launch, etc.) reads the same
// `pending` row, both would have called the unconditional UPDATE and
// both would have spawned a reviewer subprocess, producing duplicate
// GitHub reviews. The atomic CAS below is the second of two layers
// (in-process self-scheduled poll loop + cross-process SQL CAS) that
// together close the duplicate-spawn vector at both layers.
//
// Match conditions:
//   - `review_status = 'pending'` — happy-path claim.
//   - `review_status = 'pending-upstream'` — upstream-cascade backoff
//     path. pollOnce gates this state on file-backed nextRetryAfter,
//     and once that window expires the row may be reclaimed for
//     another attempt without burning review_attempts.
// Infrastructure-class `failed` rows use the dedicated
// stmtMarkInfraAutoRecoveryAttemptStarted claim above, which rechecks the
// stored failure class and recovery cap atomically. Non-infrastructure
// `failed` rows must remain failed for operator inspection; the generic claim
// must never erase their failure evidence.
//
// Terminal statuses (`posted`, `malformed`) and the durable in-flight
// state (`reviewing`) is NOT reclaimable by this CAS. `failed-orphan`
// rows use the bounded auto-reclaim pass below after lease/process
// liveness guards pass, or the explicit operator recovery path
// (`npm run retrigger-review --allow-failed-reset`) after manual
// verification. Both reset the row to `pending`, and this CAS then
// matches it on the next poll.
//
// Callers must check `result.changes === 1` before proceeding with
// the spawn. A 0-changes result means another watcher (or a parallel
// claim path) won the row, or the row's status moved to a state this
// CAS does not match — log and skip.
//
// INVARIANT — do not widen the two-status WHERE list, and do not drop the
// fields this claim stamps. This UPDATE is both:
//   (a) THE single-claim concurrency guarantee: exactly one claimant can
//       flip a row to 'reviewing', across processes, because SQLite executes
//       the row UPDATE atomically and every other status is unmatched; and
//   (b) the orphan-recovery anchor: the `reviewer_session_uuid`,
//       `reviewer_head_sha`, `reviewer_timeout_ms`, and
//       `reviewer_lease_expires_at` written here (plus `reviewer_pgid` via
//       stmtMarkReviewerPgid after spawn) are the durable reviewer handle
//       that `failedOrphanAutoReclaimDecision` / `probeReviewerProcessSession`
//       use to prove lease expiry and process-group liveness/identity (the
//       `ps` command-line must contain the session UUID — that is the
//       recycled-PGID discriminator). A claim path that skips these stamps
//       produces rows that can only ever fall to sticky failed-orphan.
// Adding 'reviewing' to the WHERE re-opens the duplicate-spawn race; adding
// 'failed' erases operator failure evidence; adding 'failed-orphan' bypasses
// the lease/liveness guards. The CAS semantics are pinned by
// test/watcher-atomic-claim.test.mjs (claim/refusal per status) and the
// surrounding hot path by test/watcher-claim-loop.test.mjs.
export const stmtMarkAttemptStarted = prepareMarkAttemptStarted(db);
export const stmtMarkRereviewCiBlocked = prepareMarkRereviewCiBlocked(db);
export const stmtMarkRereviewCiBlockedRecheck = prepareMarkRereviewCiBlockedRecheck(db);
export const stmtMarkMergedPendingReviewSkipped = prepareMarkMergedPendingReviewSkipped(db);
export const stmtMarkReviewerPgid = db.prepare(
  `UPDATE reviewed_prs
      SET reviewer_pgid = ?,
          reviewer_started_at = ?,
          reviewer_lease_expires_at = ?
    WHERE reviewer_session_uuid = ?
      AND repo = ?
      AND pr_number = ?
      AND review_status = 'reviewing'`
);
export const stmtReleaseReviewerClaim = prepareReleaseReviewerClaim(db);
export const stmtReleaseLegacyStaleReviewerClaim = prepareReleaseLegacyStaleReviewerClaim(db);
export const stmtMarkPosted = prepareMarkPosted(db);
export const stmtReleaseUnsettledPostedReview = prepareReleaseUnsettledPostedReview(db);
// Head refresh clears reviewed_prs.posted_at. The pass ledger keeps durable
// evidence that a prior review actually reached GitHub for this PR.
export const stmtHasPostedReview = db.prepare(SQL_HAS_GENUINE_POSTED_REVIEW_FOR_PR);
export const stmtHasCompletedReview = db.prepare(SQL_HAS_COMPLETED_REVIEW_FOR_PR);
export const stmtRestoreSameHeadSuppressedReviewPosted = db.prepare(
  `UPDATE reviewed_prs
      SET review_status = 'posted',
          posted_at = COALESCE(posted_at, ?),
          failed_at = NULL,
          failure_message = NULL,
          quota_reset_at_utc = NULL,
          reviewer_lease_expires_at = NULL,
          rereview_requested_at = NULL,
          rereview_reason = NULL
    WHERE repo = ?
      AND pr_number = ?
      AND review_status = 'pending'
      AND reviewer_head_sha = ?
      AND NOT EXISTS (SELECT 1 FROM explicit_review_intents AS intent
        WHERE intent.repo = reviewed_prs.repo AND intent.pr_number = reviewed_prs.pr_number
          AND intent.state = 'pending')`
);
export const stmtRestoreReviewedHeadDedupSuppressedReviewPosted = db.prepare(
  `UPDATE reviewed_prs
      SET review_status = 'posted',
          posted_at = COALESCE(posted_at, ?),
          failed_at = NULL,
          failure_message = NULL,
          quota_reset_at_utc = NULL,
          reviewer_lease_expires_at = NULL,
          reviewer_head_sha = COALESCE(NULLIF(reviewer_head_sha, ''), ?),
          rereview_requested_at = NULL,
          rereview_reason = NULL
    WHERE repo = ?
      AND pr_number = ?
      AND review_status = 'pending'
      AND (
        reviewer_head_sha IS NULL
        OR reviewer_head_sha = ''
        OR reviewer_head_sha = ?
      )
      AND NOT EXISTS (SELECT 1 FROM explicit_review_intents AS intent
        WHERE intent.repo = reviewed_prs.repo AND intent.pr_number = reviewed_prs.pr_number
          AND intent.state = 'pending')`
);
// CAS variant for reviewer-command-failed posted-reconciliation.
// The reconcile path shells out to GitHub (async) BEFORE mutating
// SQLite, so a generic repo+pr_number UPDATE could overwrite a row that moved on
// since the probe. This statement ties the `posted` write to the exact `failed`
// row + reviewer session/start + command-failed shape the probe inspected. It
// accepts explicit failed rows and lease-released pending terminal failures; a
// raced row (new claim/failure/operator action) matches 0 rows instead of being
// force-posted. Callers MUST check `.changes === 1`.
export const stmtMarkReviewerCommandFailedRecoveredPosted = prepareMarkReviewerCommandFailedRecoveredPosted(db);
export const stmtMarkFailed = db.prepare(
  "UPDATE reviewed_prs SET review_status = 'failed', failed_at = ?, failure_message = ?, quota_reset_at_utc = NULL, review_attempts = review_attempts + 1, reviewer_lease_expires_at = NULL WHERE repo = ? AND pr_number = ?"
);
// A terminal size failure or cancellation belongs only to the dispatched head/session.
export const stmtMarkClaimFailed = prepareMarkClaimFailed(db);
export { stmtMarkClaimFailed as stmtMarkSizeFailed };
export const stmtMarkSizeRetry = prepareMarkSizeRetry(db);
export const stmtFinalizePendingTerminalFailure = prepareFinalizePendingTerminalFailure(db);
export const stmtReleaseReviewLease = db.prepare(
  "UPDATE reviewed_prs SET review_status = 'pending', failed_at = ?, failure_message = ?, quota_reset_at_utc = NULL, review_attempts = review_attempts + 1, reviewer_lease_expires_at = NULL WHERE repo = ? AND pr_number = ? AND review_status = 'reviewing'"
);
// Quota-exhaustion variants: identical to markFailed / releaseReviewLease but
// ALSO persist the provider usage-cap reset time (captured from the full
// reviewer output before failure_message truncation) into quota_reset_at_utc so
// the hold-until-reset gate can honor it instead of the blind fallback window.
export const stmtMarkFailedQuota = db.prepare(
  "UPDATE reviewed_prs SET review_status = 'failed', failed_at = ?, failure_message = ?, quota_reset_at_utc = ?, review_attempts = review_attempts + 1, reviewer_lease_expires_at = NULL WHERE repo = ? AND pr_number = ?"
);
export const stmtReleaseReviewLeaseQuota = db.prepare(
  "UPDATE reviewed_prs SET review_status = 'pending', failed_at = ?, failure_message = ?, quota_reset_at_utc = ?, review_attempts = review_attempts + 1, reviewer_lease_expires_at = NULL WHERE repo = ? AND pr_number = ? AND review_status = 'reviewing'"
);
export const stmtMarkOutageTransient = db.prepare(
  "UPDATE reviewed_prs SET review_status = 'pending-upstream', failed_at = ?, failure_message = ?, quota_reset_at_utc = ?, reviewer_lease_expires_at = NULL WHERE repo = ? AND pr_number = ? AND review_status = 'reviewing'"
);
export const stmtMarkReviewerCredentialOutage = prepareMarkReviewerCredentialOutage(db);
export const stmtMarkTokenRefreshHold = prepareMarkTokenRefreshHold(db);
export const stmtPromoteReviewerCredentialOutage = preparePromoteReviewerCredentialOutage(db);
export const stmtRearmReviewerCredentialOutage = prepareRearmReviewerCredentialOutage(db);
export const stmtMarkCascadeFailed = db.prepare(
  "UPDATE reviewed_prs SET review_status = 'failed', failed_at = ?, failure_message = ?, reviewer_lease_expires_at = NULL WHERE repo = ? AND pr_number = ?"
);
export const stmtMarkPendingUpstream = db.prepare(
  "UPDATE reviewed_prs SET review_status = 'pending-upstream', failed_at = ?, failure_message = ?, reviewer_lease_expires_at = NULL, reviewer_session_uuid = NULL, reviewer_pgid = NULL, infra_auto_recover_attempts = COALESCE(infra_auto_recover_attempts, 0) + 1 WHERE repo = ? AND pr_number = ?"
);
export const stmtMarkReviewCycleCapPaused = db.prepare(
  "UPDATE reviewed_prs SET review_status = 'failed', failed_at = ?, failure_message = ?, reviewer_lease_expires_at = NULL WHERE repo = ? AND pr_number = ?"
);
export const stmtListFailedOrphanAutoReclaimCandidates = db.prepare(
  `SELECT repo, pr_number, pr_state, review_status, reviewer, review_attempts,
          last_attempted_at, failed_at, failure_message, reviewer_session_uuid,
          reviewer_pgid, reviewer_started_at, reviewer_head_sha, reviewer_timeout_ms,
          reviewer_lease_expires_at, infra_auto_recover_attempts
     FROM reviewed_prs
    WHERE pr_state = 'open'
      AND review_status = 'failed-orphan'
      AND COALESCE(infra_auto_recover_attempts, 0) < ?
    ORDER BY failed_at ASC, last_attempted_at ASC, id ASC
    LIMIT ?`
);
export const stmtAutoReclaimFailedOrphan = db.prepare(
  `UPDATE reviewed_prs
      SET review_status = 'pending',
          review_attempts = 0,
          last_attempted_at = NULL,
          posted_at = NULL,
          failed_at = ?,
          failure_message = ?,
          rereview_requested_at = ?,
          rereview_reason = ?,
          reviewer_session_uuid = NULL,
          reviewer_pgid = NULL,
          reviewer_started_at = NULL,
          reviewer_head_sha = NULL,
          reviewer_timeout_ms = NULL,
          reviewer_lease_expires_at = NULL,
          quota_reset_at_utc = NULL,
          review_population_retry_attempts = 0,
          review_population_retry_last_at = NULL,
          review_population_retry_head_sha = NULL,
          infra_auto_recover_attempts = COALESCE(infra_auto_recover_attempts, 0) + 1
    WHERE repo = ?
      AND pr_number = ?
      AND pr_state = 'open'
      AND review_status = 'failed-orphan'
      AND COALESCE(infra_auto_recover_attempts, 0) < ?
      AND COALESCE(reviewer_session_uuid, '') = COALESCE(?, '')
      AND COALESCE(reviewer_pgid, '') = COALESCE(?, '')
      AND COALESCE(reviewer_lease_expires_at, '') = COALESCE(?, '')`
);
export const stmtGetOpenPRs = db.prepare(
  "SELECT repo, pr_number, linear_ticket, labels_json FROM reviewed_prs WHERE pr_state = 'open'"
);
// Early terminal observations still owe the lifecycle poll its closeout work.
export const stmtGetPRsPendingLifecycleSync = db.prepare(
  `SELECT repo, pr_number, linear_ticket, labels_json, terminal_sync_pending
   FROM reviewed_prs WHERE pr_state = 'open' OR terminal_sync_pending = 1`
);
export const stmtMarkMerged = db.prepare(
  "UPDATE reviewed_prs SET pr_state = 'merged', merged_at = ? WHERE repo = ? AND pr_number = ?"
);
export const stmtMarkClosed = db.prepare(
  "UPDATE reviewed_prs SET pr_state = 'closed', closed_at = ? WHERE repo = ? AND pr_number = ?"
);
// Only lifecycle sync can acknowledge the closeout work it queued before the mark.
export const stmtFinalizeMergedLifecycle = db.prepare(
  `UPDATE reviewed_prs SET pr_state = 'merged', merged_at = ?, terminal_sync_pending = 0
   WHERE repo = ? AND pr_number = ?`
);
export const stmtFinalizeClosedLifecycle = db.prepare(
  `UPDATE reviewed_prs SET pr_state = 'closed', closed_at = ?, terminal_sync_pending = 0
   WHERE repo = ? AND pr_number = ? AND pr_state <> 'merged'`
);

// ── Review-freshness liveness (watcher self-pages when reviews stall) ─────────
// RCA: the 2026-07-14 and 2026-07-26/27 review stalls both read as "green"
// because reviewer dispatch succeeded while no review actually landed.
// RVFRESH-01: on 2026-08-10 the inverse failure fired a false
// "Reviews stalled" page while #5177 rereviews were landing. The row had
// re-entered remediation, which intentionally reset reviewed_prs.posted_at to
// NULL; rereview posts then updated reviewer_passes.gh_comment_id but did not
// restore posted_at, so MAX(posted_at) fell back to older merged PRs. These reads
// feed the watcher's freshness pager from durable posted-review evidence in
// reviewer_passes (gh_comment_id), never a resettable row-cycle timestamp or a
// maskable per-PR status.
const LATEST_GENUINE_POSTED_REVIEW_CANDIDATE_LIMIT = 64;

// Use the partial freshness index to read only the latest timestamp candidates
// from reviewer_passes. SQLite timestamps without an explicit offset are UTC in
// this table; append `Z` before SQLite date handling and return fixed millisecond
// UTC so the index order is stable. Node still performs the final chronological
// comparison below, avoiding correctness dependence on lexical SQL MAX().
export const stmtLatestGenuinePostedReviewAt = db.prepare(
  `SELECT ${REVIEWER_PASS_POSTED_AT_SOURCE_SQL} AS posted_at
     FROM reviewer_passes
    WHERE ${REVIEWER_PASS_GENUINE_POSTED_REVIEW_WHERE_SQL}
    ORDER BY ${REVIEWER_PASS_NORMALIZED_POSTED_AT_SQL} DESC
    LIMIT ${LATEST_GENUINE_POSTED_REVIEW_CANDIDATE_LIMIT}`
);
export const stmtCountOpenPrsAwaitingFirstPassReview = db.prepare(
  SQL_COUNT_OPEN_AWAITING_FIRST_PASS_REVIEW
);
if (!SQL_COUNT_OPEN_AWAITING_FIRST_PASS_REVIEW.includes('COUNT(*) AS n')) {
  throw new Error('First-pass admission query requires the COUNT(*) AS n projection');
}
const SQL_FIRST_PASS_ADMISSION_TIMES = SQL_COUNT_OPEN_AWAITING_FIRST_PASS_REVIEW.replace(
  'COUNT(*) AS n', 'reviewed_at',
);
export const stmtOldestOpenPrAwaitingFirstPassReview = db.prepare(SQL_FIRST_PASS_ADMISSION_TIMES);
export const stmtCountOpenPrsAwaitingRereview = db.prepare(SQL_COUNT_OPEN_AWAITING_REREVIEW);

// Normalize a reviewed_prs timestamp to epoch ms. SQLite CURRENT_TIMESTAMP is
// space-separated and tz-less, and a JS toISOString() value may have lost its
// trailing `Z`; pin any tz-less value to UTC so freshness math never falls
// through to Date.parse's local-time interpretation. Mirrors
// first-pass-review-suppression.mjs's parseReviewTimestamp so the two agree on
// the same host. Returns null for empty/unparseable input.
export function parsePostedAtMs(raw) {
  return parseReviewerPassTimestampMs(raw);
}

// Freshest genuine posted-review time across all rows (epoch ms), or null if no
// review has ever posted. reviewer_passes.gh_comment_id is linked only after the
// GitHub artifact is found, and rows are retained across re-review/remediation
// cycles, so this baseline cannot move backward when reviewed_prs.posted_at is
// cleared on re-entry. `handle` defaults to the shared db; tests pass a temp
// handle.
export function latestPostedReviewAtMs(handle = db) {
  const stmt =
    handle === db
      ? stmtLatestGenuinePostedReviewAt
      : handle.prepare(stmtLatestGenuinePostedReviewAt.source);
  let latest = null;
  for (const row of stmt.all()) {
    const candidate = parsePostedAtMs(row?.posted_at);
    if (candidate !== null && (latest === null || candidate > latest)) latest = candidate;
  }
  return latest;
}

export function countHeldOpenPrs(handle = db) {
  return Number(handle.prepare(SQL_COUNT_HELD_OPEN_PRS).get()?.n || 0);
}

// Count of currently-open PRs with no genuine posted review. Keying off
// reviewer_passes.gh_comment_id keeps the freshness pager unmaskable: a
// stale/mistaken per-PR review_status='posted' cannot hide a PR that never
// actually received a published review, while a re-entered PR with posted_at
// reset is not double-counted as first-pass-awaiting. Scoped to pr_state='open'
// so a stale closed/merged row can never hold the count above zero during a
// quiet posting lull.
export function countOpenPrsAwaitingFirstPassReview(handle = db) {
  const stmt =
    handle === db
      ? stmtCountOpenPrsAwaitingFirstPassReview
      : handle.prepare(SQL_COUNT_OPEN_AWAITING_FIRST_PASS_REVIEW);
  const n = stmt.get()?.n;
  return Number.isFinite(n) ? n : 0;
}

// Use the exact first-pass population; reviewed_at is the row admission time.
export function oldestOpenPrAwaitingFirstPassReviewAtMs(handle = db) {
  try {
    const stmt = handle === db
      ? stmtOldestOpenPrAwaitingFirstPassReview
      : handle.prepare(SQL_FIRST_PASS_ADMISSION_TIMES);
    const times = stmt.all().map(row => parsePostedAtMs(row.reviewed_at)).filter(Number.isFinite);
    if (!times.length) return null;
    return times.reduce((oldest, time) => Math.min(oldest, time), Infinity);
  } catch {
    return null;
  }
}

export function countOpenPrsAwaitingRereview(handle = db) {
  const stmt = handle === db
    ? stmtCountOpenPrsAwaitingRereview
    : handle.prepare(SQL_COUNT_OPEN_AWAITING_REREVIEW);
  const n = stmt.get()?.n;
  return Number.isFinite(n) ? n : 0;
}

export function countOpenPrsAwaitingReview(handle = db) {
  return Number(handle.prepare(SQL_COUNT_OPEN_AWAITING_REVIEW).get()?.n || 0);
}

// RPL-07 — observed reviewer spend inside an active burst-lease window, in
// `BURST_SPEND_UNIT`. Supplied to `createReviewerBurstController` as
// `readSpendUsd` so the dollar limb of the burst budget guard reads the same
// production ledger every other cost surface reads.
//
// Returns `null` — NOT zero — when the lease is unusable for a spend read or
// when passes exist but NONE carries a cost. `null` means "unreadable", and the
// burst controller degrades to its always-enforceable review-count cap rather
// than concluding a burst has spent nothing. Reporting an unknown spend as $0
// would let a lease with broken cost telemetry run to its TTL against a budget
// it was silently never checked against.
//
// PARTIAL coverage (some passes costed, some not) returns the partial sum. That
// is the common case and it is not a defect: `token_cost_usd` is written when a
// pass ENDS, so every in-flight reviewer is legitimately uncosted. The figure
// therefore trails real spend by the passes still running, which is why the
// review-count cap — not this number — is the limb that guarantees a bound.
export function readBurstScopedReviewerSpendUsd({ lease } = {}, handle = db) {
  const repos = Array.isArray(lease?.repos)
    ? lease.repos.map((repo) => String(repo || '').trim().toLowerCase()).filter(Boolean)
    : [];
  const activatedAt = lease?.activatedAt || lease?.requestedAt || null;
  if (repos.length === 0 || !activatedAt) return null;
  const spaceBound = String(activatedAt).replace('T', ' ').slice(0, 19);
  const isoDayPrefix = `${String(activatedAt).slice(0, 10)}T`;
  const row = handle.prepare(sqlSumReviewerPassSpendSince(repos.length)).get(
    activatedAt, spaceBound, isoDayPrefix, ...repos
  );
  const passCount = Number(row?.pass_count || 0);
  const uncosted = Number(row?.uncosted_pass_count || 0);
  // No passes means measured $0. Passes with no cost are an unreadable ledger.
  if (passCount > 0 && uncosted >= passCount) return null;
  const spend = Number(row?.spend_usd);
  return Number.isFinite(spend) && spend >= 0 ? spend : null;
}
