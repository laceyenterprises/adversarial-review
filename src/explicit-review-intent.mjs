import { loadAwareTimeoutSeconds } from './load-aware-timeout.mjs';
import { resolveReviewMaxWaitSeconds, REREVIEW_MAX_WAIT_SECONDS } from './review-queue-depth.mjs';

// RETRIGGERDEDUP-01: request receipts live beside review rows, never in a
// process-local flag or in the human-readable rereview_reason.
export function ensureExplicitReviewIntentSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS explicit_review_intents (
    repo TEXT NOT NULL, pr_number INTEGER NOT NULL, request_id TEXT NOT NULL,
    head_sha TEXT NOT NULL, actor TEXT NOT NULL, requested_at TEXT NOT NULL,
    expires_at TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending',
    settled_at TEXT, reason TEXT, reviewer_session_uuid TEXT, notified_at TEXT, context_json TEXT,
    wait_json TEXT, notified_wait_json TEXT, notice_comment_id INTEGER,
    PRIMARY KEY (repo, pr_number, request_id)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS explicit_review_intent_pending_head
    ON explicit_review_intents(repo, pr_number, head_sha) WHERE state = 'pending'`);
  const columns = new Set(db.prepare('PRAGMA table_info(explicit_review_intents)').all().map(row => row.name));
  for (const [column, type] of [['context_json', 'TEXT'], ['wait_json', 'TEXT'], ['notified_wait_json', 'TEXT'], ['notice_comment_id', 'INTEGER']]) {
    if (columns.has(column)) continue;
    try { db.exec(`ALTER TABLE explicit_review_intents ADD COLUMN ${column} ${type}`); }
    catch (error) { if (error.message !== `duplicate column name: ${column}`) throw error; }
  }
}

export function findExplicitReviewRequest(db, { repo, prNumber, requestId }) {
  return db.prepare(`SELECT * FROM explicit_review_intents
    WHERE repo = ? AND pr_number = ? AND request_id = ?`).get(repo, prNumber, requestId);
}

export function pendingExplicitReviewIntent(db, { repo, prNumber, headSha }) {
  return db.prepare(`SELECT * FROM explicit_review_intents WHERE repo = ? AND pr_number = ?
    AND head_sha = ? AND state = 'pending'`)
    .get(repo, prNumber, headSha);
}

export function primaryReversalReviewRequest(headSha) {
  return { requestId: `primary-reversal:${headSha}`, actor: 'hammer-review-handoff' };
}

export function isPrimaryReversalReviewIntent(intent, headSha) {
  const request = primaryReversalReviewRequest(headSha);
  return ['hammer-review-handoff', 'primary-change-gate'].includes(intent?.actor) && (intent.request_id ?? intent.requestId) === request.requestId
    && (intent.head_sha ?? headSha) === headSha;
}

export function pendingPrimaryReversalReviewIntent(db, { repo, prNumber, headSha }) {
  const intent = findExplicitReviewRequest(db, { repo, prNumber, ...primaryReversalReviewRequest(headSha) });
  if (isPrimaryReversalReviewIntent(intent, headSha) && intent.state === 'pending') return intent;
  const pending = pendingExplicitReviewIntent(db, { repo, prNumber, headSha });
  if (primaryReversalReviewContext(pending, headSha)) return pending;
  return pending && isPrimaryReversalReviewIntent(intent, headSha)
    && intent.state === 'coalesced' && intent.reason === `coalesced:${pending.request_id}` ? intent : null;
}

export function primaryReversalReviewContext(intent, headSha) {
  if (intent?.head_sha !== headSha || !intent?.context_json) return null;
  try {
    const context = JSON.parse(intent.context_json);
    return (isPrimaryReversalReviewIntent(intent, headSha) || context?.hammerParkRelease === true)
      && context?.headSha === headSha
      && (Array.isArray(context.removed) || context.unavailable === true || Array.isArray(context.regions)) ? context : null;
  } catch { return null; }
}

export function remediationReviewRequest(jobId, round) {
  return { requestId: `remediation:${jobId}:${round}`, actor: 'remediation-watch' };
}

export function disputedFindingsReviewRequest(headSha) {
  return { requestId: `disputed-findings:${headSha}`, actor: 'closure-watchdog' };
}

export function isDisputedFindingsReviewIntent(intent, headSha) {
  const request = disputedFindingsReviewRequest(headSha);
  return intent?.actor === request.actor
    && (intent.request_id ?? intent.requestId) === request.requestId
    && (intent.head_sha ?? intent.headSha) === headSha;
}

export function isRemediationReviewIntent(intent) {
  return intent?.actor === 'remediation-watch'
    && /^remediation:.+:\d+$/u.test(intent.request_id ?? intent.requestId ?? '');
}

export function priorityReviewIntent(intent) {
  return isRemediationReviewIntent(intent) ? null : intent;
}

// Called inside requestReviewRereview's IMMEDIATE transaction. Concurrent
// requests coalesce onto the pending receipt without changing its wait observation.
export function recordExplicitReviewIntent(db, {
  repo, prNumber, headSha, requestId, actor, requestedAt, context = null, waitOptions = {},
}) {
  const existing = pendingExplicitReviewIntent(db, { repo, prNumber, headSha });
  // A trusted request arriving second must retain its own provenance and win
  // admission. Keep the original wait anchor and existing request aliases.
  const promote = existing && (context?.hammerParkRelease
    || (isRemediationReviewIntent(existing) && priorityReviewIntent({ requestId, actor })));
  if (promote) {
    db.prepare(`UPDATE explicit_review_intents SET state = 'coalesced', reason = ?
      WHERE repo = ? AND pr_number = ? AND head_sha = ? AND
        (request_id = ? OR (state = 'coalesced' AND reason = ?))`)
      .run(`coalesced:${requestId}`, repo, prNumber, headSha, existing.request_id, `coalesced:${existing.request_id}`);
  }
  // Retain the legacy column as an informational threshold, never an expiry.
  const waitSeconds = loadAwareTimeoutSeconds(
    resolveReviewMaxWaitSeconds('rereview') || REREVIEW_MAX_WAIT_SECONDS,
    { ...waitOptions, maxSeconds: Infinity });
  const expiresAt = new Date(Date.parse(requestedAt) + waitSeconds * 1000).toISOString();
  db.prepare(`INSERT INTO explicit_review_intents
    (repo, pr_number, request_id, head_sha, actor, requested_at, expires_at, state, reason, context_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(repo, prNumber, requestId, headSha, actor,
    requestedAt, existing?.expires_at || expiresAt, existing && !promote ? 'coalesced' : 'pending',
    existing && !promote ? `coalesced:${existing.request_id}` : null, context ? JSON.stringify(context) : null);
  return existing && !promote ? existing : findExplicitReviewRequest(db, { repo, prNumber, requestId });
}

// Keep the row transition and receipt settlement atomic with respect to a
// concurrent operator request. A failed row CAS leaves the intent untouched.
export function handoffAutomaticReview(db, identity, reason, handoff) {
  const rowComparisonFailed = Symbol('handoff-row-comparison-failed');
  try {
    return db.transaction(() => {
      const intent = pendingExplicitReviewIntent(db, identity);
      if (priorityReviewIntent(intent)) return false;
      // Restore statements fence pending intents. Retire this worker receipt
      // first, inside the same transaction, so those fences still protect any
      // other request. Roll back settlement as well if the row CAS fails.
      if (intent) settleExplicitReviewIntent(db, intent, reason);
      if (!handoff(intent)) throw rowComparisonFailed;
      return true;
    }).immediate();
  } catch (error) {
    if (error === rowComparisonFailed) return false;
    throw error;
  }
}

export function settleExplicitReviewIntent(db, intent, reason, now = new Date().toISOString()) {
  return db.prepare(`UPDATE explicit_review_intents SET state = 'refused', settled_at = ?, notified_at = NULL, reason = ?
    WHERE repo = ? AND pr_number = ? AND request_id = ? AND state = 'pending'`)
    .run(now, reason, intent.repo, intent.pr_number, intent.request_id).changes === 1;
}

// Consumption shares the reviewing claim's identity and an IMMEDIATE write
// lock. Capacity deferrals never reach this function and never spend intent.
export function consumeExplicitReviewIntent(db, intent, { headSha, sessionUuid, now = new Date().toISOString() }) {
  return db.prepare(`UPDATE explicit_review_intents SET state = 'consumed',
    settled_at = ?, reviewer_session_uuid = ?
    WHERE repo = ? AND pr_number = ? AND request_id = ? AND head_sha = ?
      AND state = 'pending'
      AND EXISTS (SELECT 1 FROM reviewed_prs WHERE repo = ? AND pr_number = ?
        AND review_status = 'reviewing' AND reviewer_session_uuid = ?
        AND reviewer_head_sha = ?)`)
    .run(now, sessionUuid, intent.repo, intent.pr_number, intent.request_id, headSha,
      intent.repo, intent.pr_number, sessionUuid, headSha).changes === 1;
}

export function refuseFailedExplicitReviewDispatch(db, intent, sessionUuid, now = new Date().toISOString()) {
  return db.prepare(`UPDATE explicit_review_intents SET state = 'refused', settled_at = ?, notified_at = NULL,
    reason = 'reviewer-dispatch-failed' WHERE repo = ? AND pr_number = ? AND request_id = ?
      AND state = 'consumed' AND reviewer_session_uuid = ?`)
    .run(now, intent.repo, intent.pr_number, intent.request_id, sessionUuid).changes === 1;
}

// Only a launch positively known not to have started may return its receipt.
// The session CAS prevents an old launch from rearming a newer review.
export function requeueUnstartedExplicitReviewDispatch(db, intent, sessionUuid) {
  return db.prepare(`UPDATE explicit_review_intents SET state = 'pending',
    settled_at = NULL, reviewer_session_uuid = NULL, reason = NULL
    WHERE repo = ? AND pr_number = ? AND request_id = ?
      AND state = 'consumed' AND reviewer_session_uuid = ?
      AND EXISTS (SELECT 1 FROM reviewed_prs WHERE repo = ? AND pr_number = ?
        AND review_status = 'reviewing' AND reviewer_session_uuid = ?
        AND reviewer_head_sha = ?)`)
    .run(intent.repo, intent.pr_number, intent.request_id, sessionUuid,
      intent.repo, intent.pr_number, sessionUuid, intent.head_sha).changes === 1;
}

// Run before admission gates, including credential holds. Long waits are
// informational; only head movement or terminal state settles pending work.
const capacityWaitReasons = new Set([
  'reviewer-pool-saturated', 'gemini-credential-concurrency-saturated',
  'reviewer-pool-credential-capacity-zero', 'rereview-cap-reserves-first-pass-capacity',
]);

export async function reconcileExplicitReviewIntents(db, {
  repo, prNumber, headSha = null, terminal = false, wait = null, waitHeadSha = headSha, now = new Date().toISOString(), notify, logger = console,
}) {
  db.prepare(`UPDATE explicit_review_intents SET state = 'refused', settled_at = ?, notified_at = NULL,
    reason = CASE WHEN ? THEN 'pr-terminal' WHEN head_sha != ? THEN 'head-changed'
      ELSE reason END
    WHERE repo = ? AND pr_number = ? AND state = 'pending'
      AND (? OR (? IS NOT NULL AND head_sha != ?))`)
    .run(now, Number(terminal), headSha, repo, prNumber, Number(terminal), headSha, headSha);
  if (wait && waitHeadSha) {
    const observation = JSON.stringify(wait);
    db.prepare(`UPDATE explicit_review_intents SET wait_json = ?
      WHERE repo = ? AND pr_number = ? AND head_sha = ? AND state = 'pending' AND actor != 'remediation-watch' AND wait_json IS NOT ?`)
      .run(observation, repo, prNumber, waitHeadSha, observation);
  }
  const notices = db.prepare(`SELECT * FROM explicit_review_intents WHERE repo = ? AND pr_number = ?
    AND (state = 'refused' OR (state = 'pending' AND expires_at <= ? AND
      ((? AND head_sha = ?) OR actor = 'remediation-watch')))
    AND (notified_at IS NULL OR (state = 'pending' AND wait_json IS NOT notified_wait_json))`).all(repo, prNumber, now, Number(Boolean(wait)), waitHeadSha);
  for (const intent of notices) {
    try {
      const unchanged = intent.state === 'pending' && intent.notified_at !== null
        && explicitReviewRefusalBody(intent) === explicitReviewRefusalBody({ ...intent, wait_json: intent.notified_wait_json });
      const commentId = unchanged ? null : await notify(intent);
      if (commentId === false) continue;
      db.prepare(`UPDATE explicit_review_intents SET notified_at = ?, notified_wait_json = ?,
        notice_comment_id = COALESCE(?, notice_comment_id)
        WHERE repo = ? AND pr_number = ? AND request_id = ? AND state = ? AND notified_wait_json IS ? AND notified_at IS ?`)
        .run(unchanged ? intent.notified_at : now, intent.wait_json, Number.isSafeInteger(commentId) ? commentId : null, repo, prNumber,
          intent.request_id, intent.state, intent.notified_wait_json, intent.notified_at);
    } catch (error) {
      logger.warn?.(`[watcher] explicit re-review notice deferred for ${repo}#${prNumber}: ${error.message}`);
    }
  }
}

export function explicitReviewRefusalBody(intent) {
  if (isRemediationReviewIntent(intent)) {
    if (intent.state === 'pending') {
      return `### Remediation review admission pending\n\nThe watcher will re-evaluate the completion for head \`${intent.head_sha}\` under the normal review and closure policy.`;
    }
    return `### Remediation review admission settled\n\nFor head \`${intent.head_sha}\` the watcher recorded **${intent.reason}**.`;
  }
  if (intent.state === 'pending') {
    const { reason, epochId, ownerState } = JSON.parse(intent.wait_json ?? '{}');
    let detail = `reviewer capacity busy since ${intent.requested_at}`;
    if (reason && !capacityWaitReasons.has(reason)) detail = `waiting on \`${reason}\``;
    if (epochId) detail += ` for epoch \`${epochId}\` (owner state \`${ownerState}\`)`;
    if (ownerState === 'decision-held') detail += '. The held decision on the owning closer must be answered or dismissed';
    return `### Re-review queued\n\nRe-review queued for head \`${intent.head_sha}\`; `
      + `${detail}. The watcher will retry automatically.`;
  }
  return `### Re-review could not run\n\nThe accepted explicit re-review request for head `
    + `\`${intent.head_sha}\` could not dispatch: **${intent.reason}**. `
    + `Request: \`${String(intent.request_id).replace(/[<>\r\n`]/g, '')}\`. `
    + 'This request has settled; the watcher continues to track the PR lifecycle.';
}
