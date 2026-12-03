import { isGitHubRateLimitError } from './rate-limit-throttle.mjs';
import { resolveReviewerAbsoluteCeilingMs } from './reviewer-timeout-model.mjs';
import { persistReviewerAttributionForSession } from './reviewer-attribution.mjs';
import { normalizeBuilderClass, normalizeReviewerModel, reviewerRefusesBuilder } from './adapters/subject/github-pr/routing.mjs';
import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';
import { execFileSync } from 'node:child_process';

import { hasReviewerCancellation, readReviewerRunRecord, REVIEWER_LAUNCH_GRACE_MS, TERMINAL_RUN_STATES } from './adapters/reviewer-runtime/run-state.mjs';
import { reviewerPoolOwner, updateReviewerTokenLease } from './reviewer-token-pool.mjs';
import { journalReviewerTokenLease, forgetReviewerTokenLease, reconcileReviewerTokenLeases } from './reviewer-token-leases.mjs';
import {
  loginsMatch,
  resolveReviewerBotLogin,
  resolveReviewerBotLoginAliases,
} from './review-body-capture.mjs';
import {
  DEFAULT_REVIEWER_LEASE_RECOVERY_MAX_ATTEMPTS,
  resolveReviewerLeaseRecoveryEnabled,
  reviewerLeaseExpiryForRow,
} from './reviewer-lease.mjs';
import { resolveReviewerTimeoutMs } from './reviewer-timeout.mjs';
import { recordReviewLatencyEvent } from './review-latency-event-writer.mjs';
import { prepareMarkClaimFailed, prepareReleaseUnsettledPostedReview } from './review-state-statements.mjs';
import { isDaemonBounceFailure, verifyBouncedReviewerIdentity } from './daemon-bounce-recovery.mjs';
import { settleDaemonBouncePostedReview } from './daemon-bounce-posted-review.mjs';
import { directReviewerIdentity } from './reviewer-process-identity.mjs';
import { hasGeneratedReviewHygieneHold } from './reviewer-generated-review-delivery.mjs';
import { PUBLIC_HYGIENE_HOLD_FAILURE_CLASS, PUBLIC_HYGIENE_HOLD_MESSAGE } from './reviewer-outcomes.mjs';

const LEGACY_ORPHAN_FAILURE_MESSAGE =
  'Watcher restarted while review subprocess was in flight. ' +
  'A review may have been posted on GitHub by the orphaned child. ' +
  'Verify the PR before retriggering with `npm run retrigger-review`.';

const NULL_PGID_FAILURE_MESSAGE =
  'Reviewer session was claimed but its pgid was never persisted. ' +
  'The watcher likely died between the claim and spawn callback; operator must verify GitHub before clearing.';
const NULL_PGID_DIAGNOSTIC_MESSAGE =
  'Reviewer session was claimed but no live reviewer process group was found after watcher restart.';
const NULL_PGID_REARM_MESSAGE =
  `${NULL_PGID_DIAGNOSTIC_MESSAGE} ` +
  'GitHub was checked for a completed review before automatically re-arming.';
const DEFAULT_NULL_PGID_LAUNCH_GRACE_MS = REVIEWER_LAUNCH_GRACE_MS;
const UNKNOWN_REVIEWER_FAILURE_MESSAGE =
  'Reviewer session has an unknown reviewer value; operator must verify GitHub before retrying.';
const CORRUPT_SESSION_FAILURE_MESSAGE =
  'Reviewer session metadata is corrupt or incomplete; operator must verify GitHub before retrying.';
const PROBE_FAILURE_MESSAGE =
  'Reviewer session reattach probe failed; operator must verify GitHub before retrying.';
const PGID_IDENTITY_FAILURE_MESSAGE =
  'Reviewer process group is alive but does not match the recorded reviewer session; treating as sticky until operator verifies GitHub.';
const MISSING_TIMEOUT_FAILURE_MESSAGE =
  'Reviewer session launch timeout was not persisted on this row; refusing to auto-kill based on current watcher config.';
const OVERDUE_RECOVERY_FAILURE_MESSAGE =
  'Overdue reviewer recovery could not prove the process exited cleanly without a late GitHub review; operator must verify before retrying.';
const LEASE_RECOVERY_CAP_FAILURE_MESSAGE =
  'Reviewer lease recovery cap exhausted; leaving the review failed for operator inspection.';
const POSTED_REVIEW_CLEANUP_RECHECK_DELAYS_MS = Object.freeze([0]);
const reconcileOrderByDb = new WeakMap();
const reconcileStatementsByDb = new WeakMap();

function selectReconcileRows(db, matchingRows, limit) {
  const terminal = matchingRows.filter((row) => ['merged', 'closed'].includes(String(row.pr_state).toLowerCase()));
  const other = matchingRows.filter((row) => !['merged', 'closed'].includes(String(row.pr_state).toLowerCase()));
  if (!Number.isFinite(limit) || matchingRows.length <= limit) return [...terminal, ...other];

  // A capped poll must make progress in both lanes. Rotate within each lane so
  // an unreadable closed PR cannot occupy the same terminal slot every poll.
  const order = reconcileOrderByDb.get(db) || { terminalCursor: 0, otherCursor: 0, terminalTurn: true };
  const selected = [];
  let terminalTaken = 0;
  let otherTaken = 0;
  while (selected.length < limit && (terminalTaken < terminal.length || otherTaken < other.length)) {
    const takeTerminal = terminalTaken < terminal.length
      && (order.terminalTurn || otherTaken >= other.length);
    if (takeTerminal) {
      selected.push(terminal[(order.terminalCursor + terminalTaken) % terminal.length]);
      terminalTaken += 1;
    } else {
      selected.push(other[(order.otherCursor + otherTaken) % other.length]);
      otherTaken += 1;
    }
    order.terminalTurn = !takeTerminal;
  }
  if (terminal.length > 0) order.terminalCursor = (order.terminalCursor + terminalTaken) % terminal.length;
  if (other.length > 0) order.otherCursor = (order.otherCursor + otherTaken) % other.length;
  reconcileOrderByDb.set(db, order);
  return selected;
}

function splitRepoPath(repoPath) {
  const [owner, repo] = String(repoPath || '').split('/');
  return { owner, repo };
}

function livePrLifecycle(payload) {
  if (typeof payload === 'string') return { state: payload.toLowerCase(), mergedAt: null };
  if (!payload || typeof payload !== 'object') return { state: null, mergedAt: null };
  const mergedAt = payload.mergedAt || payload.merged_at || null;
  const state = mergedAt || payload.merged === true
    ? 'merged'
    : String(payload.state || payload.prState || '').trim().toLowerCase();
  return { state, mergedAt };
}

// The canonical reviewer-login table lives in `./review-body-capture.mjs`.
// This module used to keep its own copy holding ONLY the legacy PAT login
// (`<model>-reviewer-lacey`). Reviewers post via GitHub Apps now, so the real
// author is `lacey-<model>-reviewer[bot]` and the exact-equality probe below
// could never match a posted review. A reviewer that died AFTER posting was
// therefore recorded `dead-no-review`, its pass never settled, and the PR sat
// with a posted clean review that nothing would merge (observed 2026-08-22 on
// #5709, #5710, #5711). Resolve through the shared table instead of mirroring
// it, and match any known alias.
// Reviewer MODEL values this module reconciles. Deliberately narrower than the
// canonical alias table, which also keys on builder worker classes
// (`claude-code`) and token-env names (`GH_*_REVIEWER_TOKEN`) for body capture.
// `reviewed_prs.reviewer` holds a reviewer model; anything else is a corrupt row
// that must become a sticky failed-orphan rather than silently resolving to some
// bot. Only the LOGIN STRINGS come from the shared table -- that is what drifted.
const RECONCILABLE_REVIEWER_MODELS = new Set([
  'grok', 'grok-reviewer',
  'claude',
  'codex',
  'gemini',
  'pi',
  // opencode defaults to Anthropic Claude; keep the reviewer cross-model.
  'opencode',
  'hermes',
  'codex-corp', 'codex-reviewer', 'claude-reviewer', 'claude-reviewer-corp', 'gemini-reviewer',
]);

function isReconcilableReviewer(reviewer) {
  return RECONCILABLE_REVIEWER_MODELS.has(String(reviewer || '').trim().toLowerCase());
}

function reviewerBotLogin(reviewer) {
  if (!isReconcilableReviewer(reviewer)) return null;
  return resolveReviewerBotLogin(normalizeReviewerModel(reviewer) || String(reviewer).trim().toLowerCase());
}

function reviewerBotLoginAliases(reviewer) {
  if (!isReconcilableReviewer(reviewer)) return [];
  return resolveReviewerBotLoginAliases(normalizeReviewerModel(reviewer) || String(reviewer).trim().toLowerCase());
}

function parseTime(value) {
  const parsed = Date.parse(value || '');
  return Number.isFinite(parsed) ? parsed : null;
}

function parsePositiveInteger(value) {
  const numeric = Number(value);
  if (!Number.isInteger(numeric) || numeric <= 0) return null;
  return numeric;
}

function resolveNullPgidLaunchGraceMs(value) {
  return parsePositiveInteger(value) || DEFAULT_NULL_PGID_LAUNCH_GRACE_MS;
}

function reviewerRunTimeoutMs(row, fallbackMs, env = process.env) {
  return Math.min(resolveReviewerAbsoluteCeilingMs(env), parsePositiveInteger(row?.reviewer_timeout_ms)
    || parsePositiveInteger(fallbackMs)
    || resolveReviewerTimeoutMs(env));
}

function errorText(err) {
  return [
    err?.message,
    err?.code,
    err?.status,
    err?.statusCode,
    err?.response?.status,
    err?.stderr,
    err?.stdout,
  ].filter((part) => part !== null && part !== undefined && String(part).trim() !== '').join(' ');
}

function isTransientGithubProbeError(err) {
  const code = String(err?.code || err?.cause?.code || '').toUpperCase();
  if (['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN', 'ENOTFOUND', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)) {
    return true;
  }

  const status = Number(err?.status || err?.statusCode || err?.response?.status);
  if (status === 408 || status === 409 || status === 425 || status === 429 || status >= 500) {
    return true;
  }

  return isGitHubRateLimitError(err) || /timed?\s*out|timeout|socket hang up|connection (?:reset|refused|aborted|timed out)|temporary failure|temporarily unavailable|network is unreachable|try again|bad gateway|service unavailable|gateway timeout|server error|http[ /]5\d\d/i.test(errorText(err));
}

function probePgidAlive(pgid) {
  const numericPgid = Number(pgid);
  if (!Number.isInteger(numericPgid) || numericPgid <= 0) return false;
  try {
    process.kill(-numericPgid, 0);
    return true;
  } catch (err) {
    if (err?.code === 'ESRCH') return false;
    if (err?.code === 'EPERM') return true;
    return true; // An inconclusive liveness probe cannot establish absence.
  }
}

function probeReviewerSession({ pgid, sessionUuid, probeAlive = probePgidAlive } = {}) {
  const alive = probeAlive(pgid);
  if (!alive) return { alive: false, matched: false };

  const numericPgid = Number(pgid);
  if (!Number.isInteger(numericPgid) || numericPgid <= 0 || !sessionUuid) {
    return { alive: true, matched: false };
  }

  try {
    const stdout = execFileSync('ps', ['-ww', '-p', String(numericPgid), '-o', 'command='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: loadAwareTimeoutMs(2_000),
    });
    return { alive: true, matched: stdout.includes(String(sessionUuid)) };
  } catch {
    return { alive: true, matched: false };
  }
}

function commandLooksLikeReviewerProcess(command) {
  const text = String(command || '').trim();
  if (!text) return false;

  if (/(?:^|\s)(?:rg|grep|sed|awk|zsh|bash|sh)(?:\s|$)/.test(text)) return false;
  if (/(?:^|\s)node\s+--test(?:\s|$)/.test(text)) return false;
  if (/(?:^|\s)npm\s+(?:run\s+)?test(?:\s|$)/.test(text)) return false;

  return /\breviewer\.mjs\b/.test(text) ||
    /\bREVIEWER_SESSION_UUID=/.test(text) ||
    /\badversarial-reviewer\b/.test(text) ||
    /\breviewer-runtime\b/.test(text);
}

function findReviewerProcessBySessionUuid(sessionUuid, { execFileSyncImpl = execFileSync } = {}) {
  const needle = String(sessionUuid || '').trim();
  if (!needle) return { found: false };
  try {
    const stdout = execFileSyncImpl('ps', ['-ww', '-axo', 'pid=,pgid=,command='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: loadAwareTimeoutMs(2_000),
      // Full-width command lines on a busy host can exceed Node's 1 MiB default.
      maxBuffer: 8 * 1024 * 1024,
    });
    for (const line of String(stdout || '').split(/\r?\n/)) {
      if (!line.includes(needle)) continue;
      const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
      if (!match) continue;
      const pid = parsePositiveInteger(match[1]);
      const pgid = parsePositiveInteger(match[2]);
      if (pid === null || pgid === null) continue;
      const command = match[3] || '';
      if (!commandLooksLikeReviewerProcess(command)) continue;
      return { found: true, pid, pgid, command };
    }
    return { found: false };
  } catch (err) {
    return { found: null, error: err?.message || String(err) };
  }
}

function killPgid(pgid, signal = 'SIGKILL') {
  const numericPgid = Number(pgid);
  if (!Number.isInteger(numericPgid) || numericPgid <= 0) return false;
  try {
    process.kill(-numericPgid, signal);
    return true;
  } catch (err) {
    if (err?.code === 'ESRCH') return false;
    try {
      process.kill(numericPgid, signal);
      return true;
    } catch {
      return false;
    }
  }
}

function reattachReviewerFamily(reviewer) {
  const family = normalizeReviewerModel(reviewer);
  if (family) return family;
  // Older rows used these harness labels for Codex-posted verdicts.
  return reviewerBotLogin(reviewer) === resolveReviewerBotLogin('codex') ? 'codex' : null;
}

function makeReviewPostedProbe(octokit) {
  const cache = new Map();

  return async function reviewPostedAfter(row, { refresh = false, headSha = null } = {}) {
    if (reviewerRefusesBuilder(row.builderTag, reattachReviewerFamily(row.reviewer))) return null;
    const startedAtMs = parseTime(row.reviewer_started_at);

    const { owner, repo } = splitRepoPath(row.repo);
    const key = `${row.repo}#${row.pr_number}`;
    let reviews = cache.get(key);
    if (!reviews || refresh) {
      const params = {
        owner,
        repo,
        pull_number: row.pr_number,
        per_page: 100,
      };
      if (typeof octokit.paginate === 'function') {
        reviews = await octokit.paginate(octokit.rest.pulls.listReviews, params);
      } else {
        reviews = (await octokit.rest.pulls.listReviews(params)).data;
        if (Array.isArray(reviews) && reviews.length === params.per_page) {
          throw new Error(
            'review probe truncated: octokit.paginate unavailable and first page is full'
          );
        }
      }
      cache.set(key, Array.isArray(reviews) ? reviews : []);
    }

    // Match against every known alias for this reviewer (App login AND legacy
    // PAT login), tolerant of the `[bot]` suffix and case. Exact equality
    // against a single login is what stranded posted reviews before.
    const expectedLogins = reviewerBotLoginAliases(row.reviewer);
    if (!expectedLogins.length) return null;
    return cache.get(key)
      .filter((review) => expectedLogins.some((login) => loginsMatch(review?.user?.login, login)))
      .filter((review) => !headSha || review?.commit_id === headSha)
      .filter((review) => !row.reviewer_head_sha || !review?.commit_id || review.commit_id === row.reviewer_head_sha)
      .filter((review) => {
        const submittedAtMs = parseTime(review?.submitted_at);
        return submittedAtMs !== null && (startedAtMs === null || submittedAtMs >= startedAtMs);
      })
      .sort((a, b) => Date.parse(b.submitted_at) - Date.parse(a.submitted_at))[0] || null;
  };
}

async function fetchCurrentHeadSha(octokit, row) {
  const { owner, repo } = splitRepoPath(row.repo);
  const { data } = await octokit.rest.pulls.get({
    owner,
    repo,
    pull_number: row.pr_number,
  });
  return data?.head?.sha || null;
}

function prepareStatements(db) {
  if (reconcileStatementsByDb.has(db)) return reconcileStatementsByDb.get(db);
  const statements = {
    durableReviewerContext: db.prepare(
      `SELECT metadata_json FROM reviewer_passes
        WHERE repo = ? AND pr_number = ? AND pass_kind IN ('first-pass', 'rereview', 're-review')
          AND CASE WHEN json_valid(metadata_json) THEN
            COALESCE(NULLIF(json_extract(metadata_json, '$.reviewerSessionUuid'), ''),
                     NULLIF(json_extract(metadata_json, '$.sessionUuid'), ''),
                     json_extract(metadata_json, '$.session_uuid'))
          END = ?
          AND CASE WHEN json_valid(metadata_json) THEN
            COALESCE(NULLIF(json_extract(metadata_json, '$.builderTag'), ''),
                     NULLIF(json_extract(metadata_json, '$.builder_tag'), ''),
                     NULLIF(json_extract(metadata_json, '$.subjectContext.builderTag'), ''))
          END IS NOT NULL
        ORDER BY pass_id DESC LIMIT 1`
    ),
    releaseUnsettledPostedReview: prepareReleaseUnsettledPostedReview(db),
    markClaimFailed: prepareMarkClaimFailed(db),
    failHeldPass: db.prepare(`UPDATE reviewer_passes
      SET status = 'failed', ended_at = ?,
          metadata_json = json_set(metadata_json, '$.failureClass', ?, '$.failureReason', ?)
      WHERE repo = ? AND pr_number = ? AND head_sha = ?
        AND status = 'running' AND gh_comment_id IS NULL
        AND pass_kind IN ('first-pass', 'rereview', 're-review')
        AND CASE WHEN json_valid(metadata_json) THEN
          COALESCE(NULLIF(json_extract(metadata_json, '$.reviewerSessionUuid'), ''),
                   NULLIF(json_extract(metadata_json, '$.sessionUuid'), ''),
                   json_extract(metadata_json, '$.session_uuid')) END = ?`),
    listReviewing: db.prepare(
      `SELECT repo, pr_number, reviewer, review_status, review_attempts, last_attempted_at, linear_ticket,
              reviewer_session_uuid, reviewer_pgid, reviewer_started_at,
              reviewer_head_sha, reviewer_timeout_ms, reviewer_lease_expires_at,
              infra_auto_recover_attempts, pr_state, merged_at, closed_at, failure_message, failed_at
         FROM reviewed_prs
        WHERE review_status = 'reviewing'`
    ),
    releaseAdoptedBounce: db.prepare(`UPDATE reviewed_prs
      SET review_status = ?, reviewer_lease_expires_at = NULL
      WHERE repo = ? AND pr_number = ? AND pr_state = 'open' AND review_status = 'reviewing'
        AND reviewer_session_uuid = ? AND reviewer_head_sha = ? AND reviewer_pgid = ?
        AND reviewer_started_at = ? AND failure_message IS ? AND failed_at IS ?`),
    markTerminalReviewingSkipped: db.prepare(
      `UPDATE reviewed_prs
          SET review_status = 'skipped', failed_at = NULL, failure_message = ?,
              quota_reset_at_utc = NULL, reviewer_session_uuid = NULL,
              reviewer_head_sha = NULL, reviewer_timeout_ms = NULL,
              reviewer_lease_expires_at = NULL, reviewer_started_at = NULL,
              reviewer_pgid = NULL,
              merged_at = CASE WHEN pr_state = 'merged' THEN COALESCE(merged_at, ?) ELSE merged_at END,
              closed_at = CASE WHEN pr_state = 'closed' THEN COALESCE(closed_at, ?) ELSE closed_at END
        WHERE repo = ? AND pr_number = ? AND pr_state IN ('merged', 'closed')
          AND review_status = 'reviewing'`
    ),
    markClosedReviewingMerged: db.prepare(
      `UPDATE reviewed_prs
          SET pr_state = 'merged', merged_at = COALESCE(?, merged_at, ?), closed_at = NULL
        WHERE repo = ? AND pr_number = ?
          AND pr_state = 'closed' AND review_status = 'reviewing'`
    ),
    reopenClosedReviewing: db.prepare(
      `UPDATE reviewed_prs
          SET pr_state = 'open', closed_at = NULL
        WHERE repo = ? AND pr_number = ?
          AND pr_state = 'closed' AND review_status = 'reviewing'`
    ),
    markOrphan: db.prepare(
      "UPDATE reviewed_prs SET review_status = 'failed-orphan', failed_at = ?, failure_message = ?, review_attempts = review_attempts + 1 WHERE repo = ? AND pr_number = ?"
    ),
    markFailed: db.prepare(
      "UPDATE reviewed_prs SET review_status = 'failed', failed_at = ?, failure_message = ?, review_attempts = review_attempts + 1, reviewer_lease_expires_at = NULL WHERE repo = ? AND pr_number = ?"
    ),
    releasePending: db.prepare(
      `UPDATE reviewed_prs
          SET review_status = 'pending',
              failed_at = ?,
              failure_message = ?,
              review_attempts = review_attempts + 1,
              reviewer_session_uuid = NULL,
              reviewer_pgid = NULL,
              reviewer_started_at = NULL,
              reviewer_head_sha = NULL,
              reviewer_timeout_ms = NULL,
              reviewer_lease_expires_at = NULL,
              quota_reset_at_utc = NULL,
              infra_auto_recover_attempts = COALESCE(infra_auto_recover_attempts, 0) + 1,
              review_population_retry_attempts = 0,
              review_population_retry_last_at = NULL,
              review_population_retry_head_sha = NULL
        WHERE repo = ?
          AND pr_number = ?
          AND review_status = 'reviewing'`
    ),
    releaseSuperseded: db.prepare(
      `UPDATE reviewed_prs
          SET review_status = 'pending',
              failed_at = NULL,
              failure_message = NULL,
              reviewer_session_uuid = NULL,
              reviewer_pgid = NULL,
              reviewer_started_at = NULL,
              reviewer_head_sha = NULL,
              reviewer_timeout_ms = NULL,
              reviewer_lease_expires_at = NULL,
              quota_reset_at_utc = NULL,
              infra_auto_recover_attempts = 0,
              review_population_retry_attempts = 0,
              review_population_retry_last_at = NULL,
              review_population_retry_head_sha = NULL
        WHERE repo = ?
          AND pr_number = ?
          AND review_status = 'reviewing'
          AND reviewer_session_uuid = ?
          AND reviewer_head_sha = ?
          AND reviewer_pgid IS ?`
    ),
    markPosted: db.prepare(
      `UPDATE reviewed_prs
          SET review_status = 'posted',
              posted_at = ?,
              reviewer_head_sha = ?,
              failed_at = NULL,
              failure_message = NULL,
              review_attempts = review_attempts + 1,
              reviewer_lease_expires_at = NULL,
              infra_auto_recover_attempts = 0
        WHERE repo = ?
          AND pr_number = ?
          AND review_status = 'reviewing'
          AND COALESCE(reviewer_session_uuid, '') = COALESCE(?, '')
          AND NULLIF(TRIM(?), '') IS NOT NULL`
    ),
    adoptRunStatePgid: db.prepare(
      `UPDATE reviewed_prs
          SET reviewer_pgid = ?,
              reviewer_started_at = COALESCE(reviewer_started_at, ?),
              reviewer_lease_expires_at = COALESCE(reviewer_lease_expires_at, ?)
        WHERE repo = ?
          AND pr_number = ?
          AND review_status = 'reviewing'
          AND reviewer_session_uuid = ?
          AND (reviewer_pgid IS NULL OR reviewer_pgid = '')`
    ),
  };
  reconcileStatementsByDb.set(db, statements);
  return statements;
}

function settleRecoveredPostedReview({ statements, row, postedReview, log }) {
  const reviewedHead = String(postedReview.commit_id || row.reviewer_head_sha || '').trim() || null;
  const result = statements.markPosted.run(postedReview.submitted_at, reviewedHead,
    row.repo, row.pr_number, row.reviewer_session_uuid || '', reviewedHead);
  if (result.changes !== 1) {
    const released = statements.releaseUnsettledPostedReview.run(
      reviewedHead, row.repo, row.pr_number, row.reviewer_session_uuid ?? null);
    log.warn?.(`[watcher] posted-settlement-unmatched-recovery repo=${row.repo} pr=${row.pr_number} `
      + `released_to_pending=${released.changes === 1} source=reviewer-reattach`);
  }
  return result;
}

function markLegacyOrphan({ statements, row, failureAt, log }) {
  statements.markOrphan.run(failureAt, LEGACY_ORPHAN_FAILURE_MESSAGE, row.repo, row.pr_number);
  log.warn(
    `[watcher] Orphan reviewer detected for ${row.repo}#${row.pr_number} ` +
    `(last_attempted_at=${row.last_attempted_at || 'unknown'}); ` +
    `marked review_status='failed-orphan'. Operator must verify GitHub before clearing.`
  );
}

function markStickyOrphan({ statements, row, failureAt, message, log, event }) {
  statements.markOrphan.run(failureAt, message, row.repo, row.pr_number);
  log.warn(
    `[watcher] ${event} repo=${row.repo} pr=${row.pr_number} ` +
    `session=${row.reviewer_session_uuid || 'unknown'} pgid=${row.reviewer_pgid || 'unknown'}`
  );
}

function readReviewerRunRecordBestEffort(rootDir, row) {
  if (!row?.reviewer_session_uuid) return null;
  try {
    return readReviewerRunRecord(rootDir, row.reviewer_session_uuid);
  } catch {
    return null;
  }
}

function readDurableReviewerContext(statements, row) {
  if (!row.reviewer_session_uuid) return null;
  const pass = statements.durableReviewerContext.get(row.repo, row.pr_number, row.reviewer_session_uuid);
  if (!pass) return null;
  const metadata = JSON.parse(pass.metadata_json);
  const builderTag = metadata.builderTag || metadata.builder_tag || metadata.subjectContext?.builderTag;
  return { ...metadata.subjectContext, builderTag };
}

function reviewerRunStateAdoptionCandidate(row, record) {
  const pgid = parsePositiveInteger(record?.pgid);
  if (!record || record.sessionUuid !== row.reviewer_session_uuid || pgid === null) return null;
  return {
    pgid,
    spawnedAt: record.spawnedAt || row.reviewer_started_at,
    reattachToken: record.reattachToken || record.sessionUuid,
  };
}

function reviewerProcessScanAdoptionCandidate(row, processMatch, runRecord = null) {
  const pgid = parsePositiveInteger(processMatch?.pgid);
  if (processMatch?.found !== true || pgid === null) return null;
  return {
    pgid,
    spawnedAt: runRecord?.spawnedAt || row.reviewer_started_at || row.last_attempted_at,
    reattachToken: row.reviewer_session_uuid,
    source: 'process_scan',
  };
}

function nullPgidGuardWindowMs({
  row,
  runRecord,
  nullPgidGraceMs,
  reviewerDeadlineMs,
  env = process.env,
} = {}) {
  const state = String(runRecord?.state || '').trim();
  if (TERMINAL_RUN_STATES.has(state)) return 0;
  if (!runRecord && parseTime(row?.reviewer_started_at) === null) {
    return nullPgidGraceMs;
  }
  return reviewerRunTimeoutMs(row, reviewerDeadlineMs, env);
}

function reviewerLeaseExpiryAt(startedAt, timeoutMs, env = process.env) {
  const startedAtMs = parseTime(startedAt);
  const timeout = parsePositiveInteger(timeoutMs);
  if (startedAtMs === null || timeout === null) return null;
  return new Date(startedAtMs + Math.min(timeout, resolveReviewerAbsoluteCeilingMs(env))).toISOString();
}

async function reconcileReviewerSessions({
  db,
  octokit,
  rootDir = process.cwd(),
  now = new Date(),
  log = console,
  statements = prepareStatements(db),
  probeAlive = probePgidAlive,
  probeSession,
  verifyBouncedIdentity = verifyBouncedReviewerIdentity,
  settleBouncedPosted = settleDaemonBouncePostedReview,
  defaultBaseBranch = 'main',
  defaultBaseBranchByRepo = {},
  findReviewerProcess = findReviewerProcessBySessionUuid,
  killProcessGroup = killPgid,
  fetchHeadSha = (row) => fetchCurrentHeadSha(octokit, row),
  fetchLivePrState = async (row) => {
    const { owner, repo } = splitRepoPath(row.repo);
    const { data } = await octokit.rest.pulls.get({ owner, repo, pull_number: row.pr_number });
    return data || null;
  },
  findPostedReview = makeReviewPostedProbe(octokit),
  shouldReconcileRow = () => true,
  onTerminalDeadSession = async () => {},
  maxRows = Number.POSITIVE_INFINITY,
  env = process.env,
  reviewerDeadlineMs = resolveReviewerTimeoutMs(env),
  leaseRecoveryEnabled = resolveReviewerLeaseRecoveryEnabled({ env }),
  leaseRecoveryMaxAttempts = DEFAULT_REVIEWER_LEASE_RECOVERY_MAX_ATTEMPTS,
  nullPgidLaunchGraceMs = DEFAULT_NULL_PGID_LAUNCH_GRACE_MS,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  postKillReviewReprobeDelaysMs = [500, 1500, 3000],
  recordReviewLatencyEventImpl = recordReviewLatencyEvent,
  updateReviewerTokenLeaseImpl = updateReviewerTokenLease,
  reviewerPoolOwnerImpl = reviewerPoolOwner,
} = {}) {
  const limit = Number.isInteger(Number(maxRows)) && Number(maxRows) >= 0
    ? Number(maxRows)
    : Number.POSITIVE_INFINITY;
  const allRows = statements.listReviewing.all();
  // Seed legacy receipts, then renew/release independently of row selection.
  for (const row of allRows) {
    const runContext = readReviewerRunRecordBestEffort(rootDir, row)?.subjectContext;
    const durableContext = runContext?.builderTag ? null : readDurableReviewerContext(statements, row);
    const context = runContext?.builderTag ? runContext
      : { ...durableContext, ...runContext, builderTag: durableContext?.builderTag || null };
    row.builderTag = normalizeBuilderClass(context?.builderTag);
    if (context && !reviewerRefusesBuilder(row.builderTag, reattachReviewerFamily(row.reviewer))) {
      try { persistReviewerAttributionForSession(db, row, { ...context, reviewerModel: row.reviewer }); }
      catch { log.warn('[watcher] reviewer attribution recovery unavailable; original receipt retained'); }
    }
    const receipt = context?.reviewerAccountReceipt;
    if (receipt) {
      try { journalReviewerTokenLease(rootDir, row.reviewer_session_uuid, receipt.identity, receipt.lease, row.reviewer_pgid); }
      catch { log.warn('[watcher] reviewer account lease journal write unavailable'); }
    }
  }
  const releasedAccountSessions = await reconcileReviewerTokenLeases({ rootDir, rows: allRows, now, log,
    readRecord: sessionUuid => readReviewerRunRecordBestEffort(rootDir, { reviewer_session_uuid: sessionUuid }),
    probeAlive, findProcess: findReviewerProcess, ownerImpl: reviewerPoolOwnerImpl,
    updateLease: updateReviewerTokenLeaseImpl });
  const matchingRows = allRows.filter((row) => shouldReconcileRow(row, now));
  // Lifecycle sync may have just closed a PR whose reviewer is still live.
  // Start with terminal claims, then share a capped poll with stale open rows.
  const rows = selectReconcileRows(db, matchingRows, limit);
  if (rows.length === 0) return { reconciled: 0, skipped: matchingRows.length };

  const terminalCallback = onTerminalDeadSession;
  onTerminalDeadSession = async event => {
    const receipt = readReviewerRunRecordBestEffort(rootDir, event.row)?.subjectContext?.reviewerAccountReceipt;
    await terminalCallback(event);
    if (receipt && !releasedAccountSessions.has(event.row.reviewer_session_uuid)) {
      try {
        journalReviewerTokenLease(rootDir, event.row.reviewer_session_uuid, receipt.identity, receipt.lease, event.row.reviewer_pgid);
        const pgid = event.row.reviewer_pgid;
        if (pgid && probeAlive(pgid)) return;
        const found = findReviewerProcess(event.row.reviewer_session_uuid);
        if (found?.found !== false) return;
        await updateReviewerTokenLeaseImpl(receipt, 'release', { rootDir });
        forgetReviewerTokenLease(rootDir, event.row.reviewer_session_uuid);
      }
      catch { log.warn('[watcher] reviewer account release unavailable after confirmed process drain'); }
    }
  };

  const failureAt = now.toISOString();
  const recoveryCap = Number.isInteger(Number(leaseRecoveryMaxAttempts)) && Number(leaseRecoveryMaxAttempts) > 0
    ? Number(leaseRecoveryMaxAttempts)
    : DEFAULT_REVIEWER_LEASE_RECOVERY_MAX_ATTEMPTS;
  const nullPgidGraceMs = resolveNullPgidLaunchGraceMs(nullPgidLaunchGraceMs);

  function canSettlePostedReview(row) {
    if (!reviewerRefusesBuilder(row.builderTag, reattachReviewerFamily(row.reviewer))) return true;
    markStickyOrphan({ statements, row, failureAt,
      message: 'Builder or reviewer family could not be verified as eligible; operator must verify before retrying.',
      log, event: 'reviewer_reattach_family_unverified_posted' });
    return false;
  }

  function recordRecoveryEvent(row, { eventType, reason, at = failureAt, payload = {} }) {
    try {
      recordReviewLatencyEventImpl(db, {
        repo: row.repo,
        prNumber: row.pr_number,
        revisionRef: row.reviewer_head_sha || null,
        eventType,
        at,
        source: 'reviewer-reattach',
        sourceRef: row.reviewer_session_uuid || null,
        idempotencyKey: `${eventType}:${row.repo}#${row.pr_number}:${row.reviewer_session_uuid || row.last_attempted_at || 'unknown'}:${reason}`,
        reason,
        payload: {
          reviewer: row.reviewer || null,
          sessionUuid: row.reviewer_session_uuid || null,
          pgid: parsePositiveInteger(row.reviewer_pgid),
          ...payload,
        },
      });
    } catch (err) {
      log.warn(`[watcher] reviewer recovery event write failed repo=${row.repo} pr=${row.pr_number} error=${err?.message || err}`);
    }
  }

  function recoveryCapAvailable(row) {
    return Number(row.infra_auto_recover_attempts || 0) < recoveryCap;
  }

  function operatorCancelled(row) {
    return hasReviewerCancellation(rootDir, {
      sessionUuid: row.reviewer_session_uuid,
      headSha: row.reviewer_head_sha,
      pgid: parsePositiveInteger(row.reviewer_pgid),
    });
  }

  async function settleCancelledClaim(row) {
    await onTerminalDeadSession({ row, state: 'cancelled', settledAt: failureAt, reason: 'operator-cancelled' });
    statements.markClaimFailed.run(
      failureAt, '[cancelled] Operator cancelled the reviewer before a GitHub review was found.',
      row.repo, row.pr_number, row.reviewer_head_sha, row.reviewer_session_uuid,
    );
  }

  function hasHeldPublication(row) {
    return hasGeneratedReviewHygieneHold(rootDir, {
      repo: row.repo, prNumber: row.pr_number,
      headSha: row.reviewer_head_sha, sessionUuid: row.reviewer_session_uuid,
    });
  }

  async function releaseSupersededClaim(row, currentHeadSha) {
    const { changes } = statements.releaseSuperseded.run(
      row.repo, row.pr_number, row.reviewer_session_uuid, row.reviewer_head_sha, row.reviewer_pgid ?? null,
    );
    if (changes === 1) {
      await onTerminalDeadSession({
        row,
        state: 'cancelled',
        settledAt: failureAt,
        reason: 'stale-head-superseded',
      });
      log.warn(
        `[watcher] reviewer_reattach_invalidated repo=${row.repo} pr=${row.pr_number} ` +
        `session=${row.reviewer_session_uuid} pgid=${row.reviewer_pgid || 'unknown'} ` +
        `spawn_head=${row.reviewer_head_sha} current_head=${currentHeadSha}`
      );
    }
  }

  function deferHeldProbeFailure(row, probe, error) {
    if (isTransientGithubProbeError(error) || !hasHeldPublication(row)) return false;
    log.error?.(`[watcher] reviewer_reattach_held_probe_failed repo=${row.repo} pr=${row.pr_number} ` +
      `session=${row.reviewer_session_uuid} probe=${probe} status=${error?.status ?? 'unknown'}`);
    recordRecoveryEvent(row, {
      eventType: 'reviewer_reattached', reason: `public-hygiene-hold-${probe}-probe-failed`,
      payload: { outcome: 'awaiting-github-evidence' },
    });
    return true;
  }

  const failHeldClaimAndPass = db.transaction((row, reason) => {
    const { changes } = statements.markClaimFailed.run(
      failureAt, PUBLIC_HYGIENE_HOLD_MESSAGE,
      row.repo, row.pr_number, row.reviewer_head_sha, row.reviewer_session_uuid,
    );
    if (changes !== 1) return false;
    statements.failHeldPass.run(failureAt, reason, reason,
      row.repo, row.pr_number, row.reviewer_head_sha, row.reviewer_session_uuid);
    return true;
  });

  async function settleHeldPublication(row) {
    if (!hasHeldPublication(row)) return false;
    const reason = PUBLIC_HYGIENE_HOLD_FAILURE_CLASS;
    if (failHeldClaimAndPass.immediate(row, reason)) {
      await onTerminalDeadSession({ row, state: 'failed', settledAt: failureAt, reason });
      recordRecoveryEvent(row, {
        eventType: 'reviewer_reattached', reason, at: failureAt, payload: { outcome: 'failed' },
      });
    }
    return true;
  }

  function markRecoveryCapFailed(row, message) {
    const attempts = Number(row.infra_auto_recover_attempts || 0);
    statements.markFailed.run(
      failureAt,
      `[reviewer-lease-recovery-cap] ${message} ${LEASE_RECOVERY_CAP_FAILURE_MESSAGE} ` +
        `(${attempts}/${recoveryCap}).`,
      row.repo,
      row.pr_number
    );
    log.warn(
      `[watcher] reviewer_lease_recovery_cap_exhausted repo=${row.repo} pr=${row.pr_number} ` +
      `attempts=${attempts}/${recoveryCap}`
    );
  }

  for (const listedRow of rows) {
    let row = listedRow;
    const adoptedBounce = isDaemonBounceFailure(row);
    const exactDirect = Boolean(directReviewerIdentity(readReviewerRunRecordBestEffort(rootDir, row)));
    async function probeRecordedSession(candidate) {
      if ((adoptedBounce || exactDirect) && candidate.reviewer_pgid) {
        const alive = probeAlive(candidate.reviewer_pgid);
        return {
          alive,
          matched: alive && await verifyBouncedIdentity(readReviewerRunRecordBestEffort(rootDir, candidate), candidate),
        };
      }
      return typeof probeSession === 'function' ? probeSession(candidate) : probeReviewerSession({
        pgid: candidate.reviewer_pgid, sessionUuid: candidate.reviewer_session_uuid, probeAlive,
      });
    }
    let terminalState = String(row.pr_state || '').trim().toLowerCase();
    let terminalConfirmed = terminalState === 'merged';
    let closedPrStateUnverified = false;
    if (terminalState === 'closed') {
      // Unlike a merge, a close can be reversed while this watcher is down.
      // Startup reconciliation runs before lifecycle sync, so confirm the
      // live PR before killing a reviewer or making its claim terminal.
      let live;
      try {
        live = livePrLifecycle(await fetchLivePrState(row));
      } catch (err) {
        log.warn(`[watcher] reviewer_reattach_closed_pr_state_unverified repo=${row.repo} pr=${row.pr_number} error=${err?.message || err}`);
        closedPrStateUnverified = true;
      }
      if (!closedPrStateUnverified && live.state === 'open') {
        statements.reopenClosedReviewing.run(row.repo, row.pr_number);
        row = { ...row, pr_state: 'open', closed_at: null };
        log.warn(`[watcher] reviewer_reattach_reopened_pr_restored repo=${row.repo} pr=${row.pr_number}`);
      } else if (!closedPrStateUnverified && live.state === 'merged') {
        const mergedAt = live.mergedAt || failureAt;
        statements.markClosedReviewingMerged.run(live.mergedAt, mergedAt, row.repo, row.pr_number);
        row = { ...row, pr_state: 'merged', merged_at: mergedAt, closed_at: null };
        terminalState = 'merged';
        terminalConfirmed = true;
      } else if (!closedPrStateUnverified && live.state === 'closed') {
        terminalConfirmed = true;
      } else if (!closedPrStateUnverified) {
        log.warn(`[watcher] reviewer_reattach_closed_pr_state_unverified repo=${row.repo} pr=${row.pr_number} state=${live.state || 'unknown'}`);
        closedPrStateUnverified = true;
      }
    }
    if (closedPrStateUnverified) {
      // An unreadable PR cannot be safely classified as terminal. Keep a live
      // reviewer through its lease, but do not let a permanent GitHub failure
      // pin the scarce credential slot forever after that lease expires.
      const leaseExpiresAtMs = parseTime(reviewerLeaseExpiryForRow(row, {
        reviewerTimeoutMs: reviewerRunTimeoutMs(row, reviewerDeadlineMs, env),
        env,
      }));
      if (leaseExpiresAtMs === null || now.getTime() < leaseExpiresAtMs) continue;

      let pgid = parsePositiveInteger(row.reviewer_pgid);
      if (pgid === null && row.reviewer_session_uuid && typeof findReviewerProcess === 'function') {
        pgid = parsePositiveInteger(findReviewerProcess(row.reviewer_session_uuid)?.pgid);
      }
      let killSent = false;
      if (pgid !== null) {
        const sessionRow = { ...row, reviewer_pgid: pgid };
        const sessionProbe = await probeRecordedSession(sessionRow);
        const alive = typeof sessionProbe === 'boolean' ? sessionProbe : sessionProbe?.alive === true;
        const matched = typeof sessionProbe === 'boolean' ? sessionProbe : sessionProbe?.matched === true;
        if ((adoptedBounce || exactDirect) && alive && !matched) continue;
        if (alive && matched) killSent = killProcessGroup(pgid, 'SIGKILL');
      }
      await onTerminalDeadSession({
        row,
        state: 'failed',
        settledAt: failureAt,
        reason: 'closed-pr-state-unverified-lease-expired',
      });
      markStickyOrphan({
        statements,
        row,
        failureAt,
        message: `${PROBE_FAILURE_MESSAGE} Closed PR state remained unverified after reviewer lease expiry.`,
        log,
        event: 'reviewer_reattach_closed_pr_unverified_lease_expired',
      });
      log.warn(`[watcher] reviewer_reattach_closed_pr_unverified_cleanup repo=${row.repo} pr=${row.pr_number} pgid=${pgid || 'unknown'} kill_sent=${killSent ? 'true' : 'false'}`);
      continue;
    }
    if (terminalConfirmed) {
      const settledAt = (terminalState === 'merged' ? row.merged_at : row.closed_at) || failureAt;
      let killResult = false;
      let terminalPgid = parsePositiveInteger(row.reviewer_pgid);
      if (terminalPgid === null && row.reviewer_session_uuid && typeof findReviewerProcess === 'function') {
        terminalPgid = parsePositiveInteger(findReviewerProcess(row.reviewer_session_uuid)?.pgid);
      }
      if (terminalPgid !== null) {
        const terminalRow = { ...row, reviewer_pgid: terminalPgid };
        const terminalSessionProbe = await probeRecordedSession(terminalRow);
        const terminalAlive = typeof terminalSessionProbe === 'boolean'
          ? terminalSessionProbe
          : terminalSessionProbe?.alive === true;
        const terminalMatched = typeof terminalSessionProbe === 'boolean'
          ? terminalSessionProbe
          : terminalSessionProbe?.matched === true;
        if ((adoptedBounce || exactDirect) && terminalAlive && !terminalMatched) continue;
        if (terminalAlive && terminalMatched) {
          killResult = killProcessGroup(terminalPgid, 'SIGKILL');
        }
      }
      await onTerminalDeadSession({
        row,
        state: 'cancelled',
        settledAt,
        reason: `${terminalState}-pr-reviewer-claim-cleared`,
      });
      statements.markTerminalReviewingSkipped.run(
        `Cancelled active reviewer because PR is already ${terminalState}.`,
        settledAt,
        settledAt,
        row.repo,
        row.pr_number
      );
      log.warn(
        `[watcher] reviewer_reattach_terminal_claim_cleared state=${terminalState} repo=${row.repo} pr=${row.pr_number} ` +
        `session=${row.reviewer_session_uuid || 'unknown'} pgid=${terminalPgid || row.reviewer_pgid || 'unknown'} ` +
        `kill_sent=${killResult ? 'true' : 'false'}`
      );
      continue;
    }

    if (!row.reviewer_session_uuid) {
      markLegacyOrphan({ statements, row, failureAt, log });
      continue;
    }

    if (!reviewerBotLogin(row.reviewer)) {
      markStickyOrphan({
        statements,
        row,
        failureAt,
        message: `${UNKNOWN_REVIEWER_FAILURE_MESSAGE} reviewer=${row.reviewer || 'unknown'}`,
        log,
        event: 'reviewer_reattach_unknown_reviewer',
      });
      continue;
    }

    if (row.reviewer_pgid === null || row.reviewer_pgid === undefined || row.reviewer_pgid === '') {
      const runRecord = readReviewerRunRecordBestEffort(rootDir, row);
      let processMatch = null;
      let adoption = reviewerRunStateAdoptionCandidate(row, runRecord);
      if (!adoption && typeof findReviewerProcess === 'function') {
        processMatch = findReviewerProcess(row.reviewer_session_uuid);
        adoption = reviewerProcessScanAdoptionCandidate(row, processMatch, runRecord);
      }
      if (adoption) {
        const startedAt = adoption.spawnedAt || row.reviewer_started_at || row.last_attempted_at || failureAt;
        const leaseExpiresAt = reviewerLeaseExpiryAt(startedAt, row.reviewer_timeout_ms, env);
        statements.adoptRunStatePgid.run(
          adoption.pgid,
          startedAt,
          leaseExpiresAt,
          row.repo,
          row.pr_number,
          row.reviewer_session_uuid
        );
        row = {
          ...row,
          reviewer_pgid: adoption.pgid,
          reviewer_started_at: row.reviewer_started_at || startedAt,
          reviewer_lease_expires_at: row.reviewer_lease_expires_at || leaseExpiresAt,
        };
        log.log(
          `[watcher] reviewer_reattach_adopted_${adoption.source || 'run_state'} repo=${row.repo} pr=${row.pr_number} ` +
          `session=${row.reviewer_session_uuid} token=${adoption.reattachToken || row.reviewer_session_uuid} ` +
          `pgid=${adoption.pgid}`
        );
        recordRecoveryEvent(row, {
          eventType: 'reviewer_reattached',
          reason: adoption.source || 'process-evidence-adopted',
          payload: { adoptedPgid: adoption.pgid },
        });
      } else {
        if (processMatch?.found === null) {
          log.warn(
            `[watcher] reviewer_reattach_null_pgid_process_scan_failed repo=${row.repo} pr=${row.pr_number} ` +
            `session=${row.reviewer_session_uuid} error=${processMatch.error || 'unknown'}`
          );
        }
        const claimedAtMs = parseTime(row.last_attempted_at);
        const guardWindowMs = nullPgidGuardWindowMs({
          row,
          runRecord,
          nullPgidGraceMs,
          reviewerDeadlineMs,
          env,
        });
        if (
          claimedAtMs !== null &&
          now.getTime() <= claimedAtMs + guardWindowMs
        ) {
          const claimedAgeMs = Math.max(0, now.getTime() - claimedAtMs);
          log.log(
            `[watcher] reviewer_reattach_null_pgid_guard_active repo=${row.repo} pr=${row.pr_number} ` +
            `session=${row.reviewer_session_uuid} last_attempted_at=${row.last_attempted_at} ` +
            `age_ms=${claimedAgeMs} guard_ms=${guardWindowMs} run_state=${runRecord?.state || 'missing'}`
          );
          continue;
        }

        // A known refused pair must never settle a posted review, even when
        // the process exited before its PGID reached the durable claim.
        if (row.builderTag && reviewerRefusesBuilder(row.builderTag, reattachReviewerFamily(row.reviewer))) {
          markStickyOrphan({ statements, row, failureAt,
            message: 'Builder or reviewer family could not be verified as eligible; operator must verify before retrying.',
            log, event: 'reviewer_reattach_family_refused' });
          continue;
        }

        let currentHeadSha = null;
        try {
          currentHeadSha = await fetchHeadSha(row);
        } catch (err) {
          if (deferHeldProbeFailure(row, 'head', err)) continue;
          if (isTransientGithubProbeError(err)) {
            log.warn(
              `[watcher] reviewer_reattach_null_pgid_head_probe_transient repo=${row.repo} pr=${row.pr_number} ` +
              `session=${row.reviewer_session_uuid} error=${err?.message || err}; leaving review_status='reviewing' for retry`
            );
            continue;
          }
          log.warn(
            `[watcher] reviewer_reattach_null_pgid_head_probe_failed repo=${row.repo} pr=${row.pr_number} ` +
            `session=${row.reviewer_session_uuid} error=${err?.message || err}`
          );
          markStickyOrphan({
            statements,
            row,
            failureAt,
            message: `${NULL_PGID_FAILURE_MESSAGE} Head probe failed before safe auto-rearm: ${err?.message || err}`,
            log,
            event: 'reviewer_reattach_missing_pgid_probe_failed',
          });
          continue;
        }

        // The private hold belongs to the old head. A verified new head
        // supersedes it even if GitHub review-list evidence is unavailable.
        if (row.reviewer_head_sha && currentHeadSha && currentHeadSha !== row.reviewer_head_sha
          && hasHeldPublication(row)) {
          await releaseSupersededClaim(row, currentHeadSha);
          continue;
        }

        const cancelled = operatorCancelled(row);
        let postedReview = null;
        try {
          const probeRow = {
            ...row,
            reviewer_started_at: row.reviewer_started_at || null,
          };
          postedReview = await findPostedReview(probeRow, {
            refresh: true,
            ...(cancelled ? { headSha: row.reviewer_head_sha } : {}),
          });
        } catch (err) {
          if (deferHeldProbeFailure(row, 'review', err)) continue;
          if (isTransientGithubProbeError(err)) {
            log.warn(
              `[watcher] reviewer_reattach_null_pgid_review_probe_transient repo=${row.repo} pr=${row.pr_number} ` +
              `session=${row.reviewer_session_uuid} error=${err?.message || err}; leaving review_status='reviewing' for retry`
            );
            continue;
          }
          log.warn(
            `[watcher] reviewer_reattach_null_pgid_review_probe_failed repo=${row.repo} pr=${row.pr_number} ` +
            `session=${row.reviewer_session_uuid} error=${err?.message || err}`
          );
          markStickyOrphan({
            statements,
            row,
            failureAt,
            message: `${NULL_PGID_FAILURE_MESSAGE} Review probe failed before safe auto-rearm: ${err?.message || err}`,
            log,
            event: 'reviewer_reattach_missing_pgid_probe_failed',
          });
          continue;
        }

        if (postedReview && (!currentHeadSha || !postedReview.commit_id || postedReview.commit_id === currentHeadSha)) {
          if (!canSettlePostedReview(row)) continue;
          await onTerminalDeadSession({
            row,
            state: 'completed',
            settledAt: postedReview.submitted_at,
            reason: 'posted-review-recovered-null-pgid',
          });
          const markPostedResult = settleRecoveredPostedReview({ statements, row, postedReview, log });
          if (markPostedResult.changes !== 1) {
            log.warn(
              `[watcher] reviewer_reattach_null_pgid_recovered_cas_miss repo=${row.repo} pr=${row.pr_number} ` +
              `session=${row.reviewer_session_uuid || 'unknown'}`
            );
            continue;
          }
          log.log(
            `[watcher] reviewer_reattach_null_pgid_recovered repo=${row.repo} pr=${row.pr_number} ` +
            `session=${row.reviewer_session_uuid} posted_at=${postedReview.submitted_at}`
          );
          recordRecoveryEvent(row, {
            eventType: 'reviewer_reattached',
            reason: 'posted-review-recovered-null-pgid',
            at: postedReview.submitted_at,
            payload: { outcome: 'posted' },
          });
          continue;
        }

        if (cancelled) {
          if (!currentHeadSha) continue;
          if (currentHeadSha === row.reviewer_head_sha) {
            await settleCancelledClaim(row);
            continue;
          }
        }
        if ((!currentHeadSha || currentHeadSha === row.reviewer_head_sha) && await settleHeldPublication(row)) continue;
        const canRecover = recoveryCapAvailable(row);
        await onTerminalDeadSession({
          row,
          state: canRecover ? 'cancelled' : 'failed',
          settledAt: failureAt,
          reason: 'missing-pgid-no-live-reviewer',
        });
        if (canRecover) {
          statements.releasePending.run(
            failureAt,
            NULL_PGID_REARM_MESSAGE,
            row.repo,
            row.pr_number
          );
          log.warn(
            `[watcher] reviewer_reattach_null_pgid_requeued repo=${row.repo} pr=${row.pr_number} ` +
            `session=${row.reviewer_session_uuid} current_head=${currentHeadSha || 'unknown'} ` +
            `recovery_attempt=${Number(row.infra_auto_recover_attempts || 0) + 1}/${recoveryCap}`
          );
          recordRecoveryEvent(row, {
            eventType: 'reviewer_reaped',
            reason: 'missing-pgid-no-live-reviewer',
            payload: { outcome: 'requeued' },
          });
        } else {
          markRecoveryCapFailed(row, NULL_PGID_DIAGNOSTIC_MESSAGE);
        }
        continue;
      }
    }

    // Process adoption and launch grace precede family classification. Unknown
    // launch context continues through ordinary liveness/retry recovery.
    if (row.builderTag && reviewerRefusesBuilder(row.builderTag, reattachReviewerFamily(row.reviewer))) {
      markStickyOrphan({ statements, row, failureAt,
        message: 'Builder or reviewer family could not be verified as eligible; operator must verify before retrying.',
        log, event: 'reviewer_reattach_family_refused' });
      continue;
    }

    if (parseTime(row.reviewer_started_at) === null) {
      markStickyOrphan({
        statements,
        row,
        failureAt,
        message: `${CORRUPT_SESSION_FAILURE_MESSAGE} reviewer_started_at=${row.reviewer_started_at || 'missing'}`,
        log,
        event: 'reviewer_reattach_corrupt_started_at',
      });
      continue;
    }

    let currentHeadSha = null;
    try {
      currentHeadSha = await fetchHeadSha(row);
    } catch (err) {
      if (deferHeldProbeFailure(row, 'head', err)) continue;
      if (adoptedBounce || isTransientGithubProbeError(err)) {
        log.warn(
          `[watcher] reviewer_reattach_head_probe_transient repo=${row.repo} pr=${row.pr_number} ` +
          `session=${row.reviewer_session_uuid} error=${err?.message || err}; leaving review_status='reviewing' for retry`
        );
        continue;
      }
      log.warn(
        `[watcher] reviewer_reattach_head_probe_failed repo=${row.repo} pr=${row.pr_number} ` +
        `session=${row.reviewer_session_uuid} error=${err?.message || err}`
      );
      markStickyOrphan({
        statements,
        row,
        failureAt,
        message: `${PROBE_FAILURE_MESSAGE} head probe failed: ${err?.message || err}`,
        log,
        event: 'reviewer_reattach_probe_failed',
      });
      continue;
    }
    if (adoptedBounce && !currentHeadSha) continue;

    const sessionProbe = await probeRecordedSession(row);
    const alive = typeof sessionProbe === 'boolean' ? sessionProbe : sessionProbe?.alive === true;
    const sessionMatched = typeof sessionProbe === 'boolean' ? sessionProbe : sessionProbe?.matched === true;
    const headChanged = Boolean(
      row.reviewer_head_sha &&
      currentHeadSha &&
      row.reviewer_head_sha !== currentHeadSha
    );
    let postedReview = null;

    async function probePostedReviewOrMarkSticky({ refresh = false, headSha = null } = {}) {
      try {
        postedReview = await findPostedReview(row, { refresh, ...(headSha ? { headSha } : {}) });
        return true;
      } catch (err) {
        if (deferHeldProbeFailure(row, 'review', err)) return false;
        if (adoptedBounce || isTransientGithubProbeError(err)) {
          log.warn(
            `[watcher] reviewer_reattach_review_probe_transient repo=${row.repo} pr=${row.pr_number} ` +
            `session=${row.reviewer_session_uuid} error=${err?.message || err}; leaving review_status='reviewing' for retry`
          );
          return false;
        }
        log.warn(
          `[watcher] reviewer_reattach_review_probe_failed repo=${row.repo} pr=${row.pr_number} ` +
          `session=${row.reviewer_session_uuid} error=${err?.message || err}`
        );
        markStickyOrphan({
          statements,
          row,
          failureAt,
          message: `${PROBE_FAILURE_MESSAGE} review probe failed: ${err?.message || err}`,
          log,
          event: 'reviewer_reattach_probe_failed',
        });
        return false;
      }
    }

    async function probePostedReviewAfterRecoveryDeath({ headSha = null } = {}) {
      const delays = Array.isArray(postKillReviewReprobeDelaysMs)
        ? postKillReviewReprobeDelaysMs
        : [];
      for (let attempt = 0; attempt <= delays.length; attempt += 1) {
        if (attempt > 0) {
          const delayMs = Number(delays[attempt - 1]);
          if (Number.isFinite(delayMs) && delayMs > 0) {
            await sleep(delayMs);
          }
        }
        if (!(await probePostedReviewOrMarkSticky({ refresh: true, headSha }))) return false;
        if (postedReview) return true;
      }
      return true;
    }

    async function tryRecoverOverdueAliveSession({ launchTimeoutMs, orphanAgeMs }) {
      const recoverySignals = ['SIGTERM', 'SIGKILL'];
      let latestSessionProbe = { alive: true, matched: true };
      let lastSignal = null;

      for (const signal of recoverySignals) {
        if (adoptedBounce || exactDirect) {
          const fresh = await probeRecordedSession(row);
          if (!fresh.alive || !fresh.matched) return true;
        }
        lastSignal = signal;
        killProcessGroup(row.reviewer_pgid, signal);
        for (let attempt = 0; attempt < 3; attempt += 1) {
          await sleep(signal === 'SIGTERM' ? 200 : 100);
          latestSessionProbe = await probeRecordedSession(row);
          const stillAlive = typeof latestSessionProbe === 'boolean'
            ? latestSessionProbe
            : latestSessionProbe?.alive === true;
          if (!stillAlive) {
            if (adoptedBounce) return true; // The ordinary dead-session path settles the original claim.
            // Let the next poll settle operator cancellation with the exact-head probe.
            if (operatorCancelled(row)) return true;
            if (!(await probePostedReviewAfterRecoveryDeath())) return true;
            if (postedReview) {
              markStickyOrphan({
                statements,
                row,
                failureAt,
                message:
                  `Reviewer session ${row.reviewer_session_uuid} posted a GitHub review at ` +
                  `${postedReview.submitted_at} after overdue recovery. Operator must inspect before retrying.`,
                log,
                event: 'reviewer_reattach_deadline_posted_during_recovery',
              });
              return true;
            }

            if (await settleHeldPublication(row)) return true;
            const canRecover = leaseRecoveryEnabled && recoveryCapAvailable(row);
            await onTerminalDeadSession({
              row,
              state: canRecover ? 'cancelled' : 'failed',
              settledAt: failureAt,
              reason: 'deadline-exceeded',
            });
            const message =
              `Reviewer session ${row.reviewer_session_uuid} (pgid ${row.reviewer_pgid}) was orphaned by a ` +
              `supervisor restart, exceeded its persisted launch timeout (age ${orphanAgeMs}ms > ${launchTimeoutMs}ms), ` +
              `and was confirmed dead before automatic re-review.`;
            if (canRecover) {
              statements.releasePending.run(
                failureAt,
                `[reviewer-timeout] ${message}`,
                row.repo,
                row.pr_number
              );
              log.warn(
                `[watcher] reviewer_reattach_deadline_requeued repo=${row.repo} pr=${row.pr_number} ` +
                `session=${row.reviewer_session_uuid} pgid=${row.reviewer_pgid} age_ms=${orphanAgeMs} ` +
                `deadline_ms=${launchTimeoutMs} final_signal=${signal} ` +
                `recovery_attempt=${Number(row.infra_auto_recover_attempts || 0) + 1}/${recoveryCap}`
              );
            } else {
              if (leaseRecoveryEnabled) {
                markRecoveryCapFailed(row, message);
              } else {
                statements.markFailed.run(
                  failureAt,
                  message,
                  row.repo,
                  row.pr_number
                );
              }
              log.warn(
                `[watcher] reviewer_reattach_deadline_exceeded repo=${row.repo} pr=${row.pr_number} ` +
                `session=${row.reviewer_session_uuid} pgid=${row.reviewer_pgid} age_ms=${orphanAgeMs} ` +
                `deadline_ms=${launchTimeoutMs} final_signal=${signal}`
              );
            }
            return true;
          }
        }
      }

      markStickyOrphan({
        statements,
        row,
        failureAt,
        message:
          `${OVERDUE_RECOVERY_FAILURE_MESSAGE} last_signal=${lastSignal || 'none'} ` +
          `age_ms=${orphanAgeMs} timeout_ms=${launchTimeoutMs}`,
        log,
        event: 'reviewer_reattach_deadline_recovery_inconclusive',
      });
      return true;
    }

    if (alive) {
      if (!sessionMatched) {
        if (adoptedBounce || exactDirect) continue;
        markStickyOrphan({
          statements,
          row,
          failureAt,
          message: PGID_IDENTITY_FAILURE_MESSAGE,
          log,
          event: 'reviewer_reattach_identity_mismatch',
        });
        continue;
      }

      if (headChanged) {
        if (adoptedBounce) continue;
        killProcessGroup(row.reviewer_pgid, 'SIGKILL');
        await releaseSupersededClaim(row, currentHeadSha);
        continue;
      }

      if (!(await probePostedReviewOrMarkSticky())) continue;

      if (postedReview) {
        log.log(
          `[watcher] reviewer_reattach_posted_live_owner_retained repo=${row.repo} pr=${row.pr_number} ` +
          `session=${row.reviewer_session_uuid} pgid=${row.reviewer_pgid} posted_at=${postedReview.submitted_at}`
        );
        continue;
      }

      // Deadline watchdog. A reviewer spawned `detached` survives a supervisor
      // bounce on purpose, but its in-process wall-clock timer died with that
      // supervisor — so an orphan reattached here has nothing left to time it
      // out. Leaving it "reattached" lets it run unbounded (the 5h17m incident)
      // and pins the row in `reviewing`, which blocks remediation rereview as
      // `review-in-flight`. If it has already blown past the reviewer deadline
      // without posting a review (the postedReview branch above handled the
      // posted case), attempt bounded recovery. Only auto-fail after the
      // process is confirmed dead and GitHub is reprobed with no late review.
      // Any ambiguity falls back to sticky/manual recovery.
      const orphanAgeMs = now.getTime() - parseTime(row.reviewer_started_at);
      const persistedTimeoutMs = parsePositiveInteger(row.reviewer_timeout_ms);
      const launchTimeoutMs = persistedTimeoutMs === null ? null
        : Math.min(persistedTimeoutMs, resolveReviewerAbsoluteCeilingMs(env));
      if (launchTimeoutMs === null && Number.isFinite(orphanAgeMs) && orphanAgeMs > reviewerDeadlineMs) {
        markStickyOrphan({
          statements,
          row,
          failureAt,
          message: `${MISSING_TIMEOUT_FAILURE_MESSAGE} reviewer_started_at=${row.reviewer_started_at}`,
          log,
          event: 'reviewer_reattach_missing_timeout',
        });
        continue;
      }
      if (Number.isFinite(orphanAgeMs) && launchTimeoutMs !== null && orphanAgeMs > launchTimeoutMs) {
        await tryRecoverOverdueAliveSession({ launchTimeoutMs, orphanAgeMs });
        continue;
      }

      log.log(
        `[watcher] reviewer_reattach_alive repo=${row.repo} pr=${row.pr_number} ` +
        `reattached to reviewer session=${row.reviewer_session_uuid} pgid=${row.reviewer_pgid}`
      );
      recordRecoveryEvent(row, {
        eventType: 'reviewer_reattached',
        reason: 'live-process-group',
        payload: { outcome: 'active' },
      });
      continue;
    }

    if (headChanged) {
      await releaseSupersededClaim(row, currentHeadSha);
      continue;
    }

    const cancelled = operatorCancelled(row);
    if (cancelled && !currentHeadSha) continue;
    const reviewProbeSucceeded = cancelled || adoptedBounce
      ? await probePostedReviewAfterRecoveryDeath({ headSha: row.reviewer_head_sha })
      : await probePostedReviewOrMarkSticky();
    if (!reviewProbeSucceeded) continue;

    if (postedReview) {
      if (!canSettlePostedReview(row)) continue;
      let changes;
      if (adoptedBounce) {
        try {
          changes = settleBouncedPosted({
            db, rootDir, row, postedAt: postedReview.submitted_at, postedReview,
            defaultBaseBranch: defaultBaseBranchByRepo[row.repo] || defaultBaseBranch,
          });
        } catch (err) {
          log.warn(`[watcher] adopted reviewer settlement deferred session=${row.reviewer_session_uuid}: ${err.message}`);
          continue;
        }
        if (changes !== 1) continue;
      }
      await onTerminalDeadSession({
        row,
        state: 'completed',
        settledAt: postedReview.submitted_at,
        reason: 'posted-review-recovered',
      });
      if (!adoptedBounce) {
        changes = settleRecoveredPostedReview({ statements, row, postedReview, log }).changes;
      }
      if (changes !== 1) {
        log.warn(
          `[watcher] reviewer_reattach_recovered_cas_miss repo=${row.repo} pr=${row.pr_number} ` +
          `session=${row.reviewer_session_uuid || 'unknown'} pgid=${row.reviewer_pgid || 'unknown'}`
        );
        continue;
      }
      log.log(
        `[watcher] reviewer_reattach_recovered repo=${row.repo} pr=${row.pr_number} ` +
        `session=${row.reviewer_session_uuid} pgid=${row.reviewer_pgid || 'unknown'} posted_at=${postedReview.submitted_at}`
      );
      recordRecoveryEvent(row, {
        eventType: 'reviewer_reattached',
        reason: 'posted-review-recovered',
        at: postedReview.submitted_at,
        payload: { outcome: 'posted' },
      });
      continue;
    }

    if (cancelled) {
      await settleCancelledClaim(row);
      continue;
    }
    if (await settleHeldPublication(row)) continue;
    if (adoptedBounce) {
      const released = statements.releaseAdoptedBounce.run(
        leaseRecoveryEnabled ? 'pending' : 'failed', row.repo, row.pr_number,
        row.reviewer_session_uuid, row.reviewer_head_sha, row.reviewer_pgid, row.reviewer_started_at,
        row.failure_message, row.failed_at,
      );
      if (released.changes === 1) {
        await onTerminalDeadSession({ row, state: 'failed', settledAt: failureAt, reason: 'dead-no-review' });
      }
      continue;
    }
    const canRecover = leaseRecoveryEnabled && recoveryCapAvailable(row);
    await onTerminalDeadSession({
      row,
      state: canRecover ? 'cancelled' : 'failed',
      settledAt: failureAt,
      reason: 'dead-no-review',
    });
    const deadNoReviewMessage =
      `Reviewer session ${row.reviewer_session_uuid} is no longer alive and no GitHub review was found from ` +
      `${reviewerBotLogin(row.reviewer)} since ${row.reviewer_started_at || 'unknown start time'}.`;
    if (canRecover) {
      statements.releasePending.run(
        failureAt,
        deadNoReviewMessage,
        row.repo,
        row.pr_number
      );
      log.warn(
        `[watcher] reviewer_reattach_requeued repo=${row.repo} pr=${row.pr_number} ` +
        `session=${row.reviewer_session_uuid} pgid=${row.reviewer_pgid || 'unknown'} ` +
        `recovery_attempt=${Number(row.infra_auto_recover_attempts || 0) + 1}/${recoveryCap}`
      );
      recordRecoveryEvent(row, {
        eventType: 'reviewer_reaped',
        reason: 'dead-no-review',
        payload: { outcome: 'requeued' },
      });
    } else {
      if (leaseRecoveryEnabled) {
        markRecoveryCapFailed(row, deadNoReviewMessage);
      } else {
        statements.markFailed.run(
          failureAt,
          deadNoReviewMessage,
          row.repo,
          row.pr_number
        );
      }
      log.warn(
        `[watcher] reviewer_reattach_dead repo=${row.repo} pr=${row.pr_number} ` +
        `session=${row.reviewer_session_uuid} pgid=${row.reviewer_pgid || 'unknown'}`
      );
    }
  }

  return { reconciled: rows.length, skipped: Math.max(0, matchingRows.length - rows.length) };
}

export {
  LEGACY_ORPHAN_FAILURE_MESSAGE,
  NULL_PGID_FAILURE_MESSAGE,
  DEFAULT_NULL_PGID_LAUNCH_GRACE_MS,
  PGID_IDENTITY_FAILURE_MESSAGE,
  POSTED_REVIEW_CLEANUP_RECHECK_DELAYS_MS,
  killPgid,
  makeReviewPostedProbe,
  findReviewerProcessBySessionUuid,
  probePgidAlive,
  probeReviewerSession,
  reconcileReviewerSessions,
  resolveNullPgidLaunchGraceMs,
  reviewerBotLogin,
  reviewerBotLoginAliases,
  isTransientGithubProbeError,
};
