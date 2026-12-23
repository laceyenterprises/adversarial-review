import { loadAwareTimeoutSeconds } from './load-aware-timeout.mjs';
import { loadRoleConfig } from './role-config.mjs';
import { legacyFollowUpReviewerRole, reviewerRoleFromRoute } from './follow-up-reviewer-identity.mjs';
import { validateReviewerAttribution } from './reviewer-attribution.mjs';
import { suppressFinalRoundFollowUp } from './comment-only-final-round.mjs';
import { recordCascadeFailure } from './reviewer-cascade.mjs';
import { DEFAULT_REVIEWER_LEASE_RECOVERY_MAX_ATTEMPTS } from './reviewer-lease.mjs';
import { reviewBodyHasScopeViolationFinding } from './additive-only-scope.mjs';
import {
  classifyFollowUpCriticality,
  createFollowUpJob,
  resolveRoundBudgetForJob,
  summarizePRRemediationLedger,
} from './follow-up-jobs.mjs';
import { getConfig } from './config-loader.mjs';
import { recordReviewLatencyEvent } from './review-latency-event-writer.mjs';
import { prepareReleaseUnsettledPostedReview } from './review-state-statements.mjs';
import { readSingleReviewDecision } from './review-mode-latency.mjs';
import { readReviewerRunRecord, TERMINAL_RUN_STATES } from './adapters/reviewer-runtime/run-state.mjs';
import { inFlightReviewerSessions } from './reviewer-session-registry.mjs';
import { hasGeneratedReviewHygieneHold } from './reviewer-generated-review-delivery.mjs';
import { verifyPgidIdentitySync } from './process-group-identity.mjs';
import { bouncedPostedReviewSettleSql, isDaemonBounceFailure } from './daemon-bounce-recovery.mjs';
import { calculateReviewerCeilingSeconds, resolveReviewerCeilingConfig, resolveReviewerIdleTimeoutSeconds } from './reviewer-timeout-model.mjs';
import { NEXT_ACTION_DEADLINE_MS } from './pr-next-action.mjs';
import { readNoProgressLane } from './watcher-no-progress-lane.mjs';
import { isOperatorHeld } from './operator-hold-labels.mjs';
import { attachTtmOwnership, ensureTtmOwnerSchema, pageTtmStuckFlags } from './ttm-owner.mjs';
import { currentRereviewCiAdmission } from './ttm-tracker.mjs';
import {
  resolveHandoffConfig,
  signalFollowUpDaemonWake,
} from './handoff-wake.mjs';

const DEFAULT_RUNNING_PASS_TIMEOUT_SECONDS = 3600;
const RUNNING_PASS_TIMEOUT_FAILURE_CLASS = 'reviewer-timeout';
const RUNNING_PASS_TIMEOUT_FAILURE_REASON = 'running-pass-timeout';
const POSTED_REVIEW_ARTIFACT_RECOVERY_CLASS = 'posted-review-artifact-recovery';
const POSTED_REVIEW_ARTIFACT_RECOVERY_REASON = 'running-pass-had-github-review-artifact';
const INFRA_AUTO_RECOVER_CAP = DEFAULT_REVIEWER_LEASE_RECOVERY_MAX_ATTEMPTS;
const REVIEWER_SETTLE_GRACE_SECONDS = 300;
const REVIEWER_CEILING_SLACK_SECONDS = 600;
const idleReapSeconds = (idleSeconds) => Math.ceil(idleSeconds * 1.5) + 30;
const ceilingReapSeconds = (ceilingSeconds) => ceilingSeconds + REVIEWER_CEILING_SLACK_SECONDS;
const VERDICT_MODE_ENFORCE = 'enforce';
const VERDICT_MODE_ADVISORY_ONLY = 'advisory-only';
const ADVISORY_ONLY_REVIEW_HEADER_RE = /^## Adversarial Review \(advisory-only\)\b/;

function parseMetadataJson(raw) {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function parseTimestampMs(value) {
  if (!value) return null;
  const text = String(value);
  const ms = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text : `${text}Z`);
  return Number.isFinite(ms) ? ms : null;
}

function reviewerSessionUuidFromPass(row) {
  const metadata = parseMetadataJson(row?.metadata_json);
  const value = metadata.reviewerSessionUuid;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function hasPostedReviewArtifact(row) {
  return typeof row?.gh_comment_id === 'string' && row.gh_comment_id.trim() !== '';
}

function normalizeRecoveredVerdictMode(row) {
  const metadata = parseMetadataJson(row?.metadata_json);
  const explicit = String(metadata.verdictMode || metadata.verdict_mode || '').trim();
  if (explicit === VERDICT_MODE_ADVISORY_ONLY) return VERDICT_MODE_ADVISORY_ONLY;
  const [firstLine = ''] = String(row?.body_md || '').trimStart().split(/\r?\n/, 1);
  return ADVISORY_ONLY_REVIEW_HEADER_RE.test(firstLine)
    ? VERDICT_MODE_ADVISORY_ONLY
    : VERDICT_MODE_ENFORCE;
}

function resolveRecoveredFollowUpBaseBranch(repo, {
  defaultBaseBranch = 'main',
  defaultBaseBranchByRepo = {},
} = {}) {
  const repoSpecific = defaultBaseBranchByRepo?.[repo];
  const candidate = typeof repoSpecific === 'string' && repoSpecific.trim()
    ? repoSpecific
    : defaultBaseBranch;
  return typeof candidate === 'string' && candidate.trim() ? candidate.trim() : 'main';
}

function builderTagFromRecoveredPass(row) {
  const metadata = parseMetadataJson(row?.metadata_json);
  const value = metadata.builderTag || metadata.builder_tag || metadata.subjectContext?.builderTag;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function shouldQueueRecoveredPostedReviewFollowUp(row, {
  reviewBodyHasScopeViolationFindingImpl = reviewBodyHasScopeViolationFinding,
} = {}) {
  const reviewBody = String(row?.body_md || '');
  if (!reviewBody.trim()) {
    return { queue: false, reason: 'empty-review-body' };
  }
  if (normalizeRecoveredVerdictMode(row) === VERDICT_MODE_ADVISORY_ONLY) {
    return { queue: false, reason: 'advisory-only-review' };
  }
  if (reviewBodyHasScopeViolationFindingImpl(reviewBody)) {
    return { queue: false, reason: 'scope-violation' };
  }
  return { queue: true, reason: null };
}

function recoveredReviewerRole(metadata, row) {
  if (Object.hasOwn(metadata, 'reviewerRole')) return metadata.reviewerRole ?? null;
  // Legacy reviewer_class was inferred from reviewer_model in the pass writer.
  // Use it to reject conflicting known values, never to grant a reader role
  // for an otherwise unrecognized concrete model.
  const modelRole = legacyFollowUpReviewerRole(row.reviewer_model);
  const classRole = reviewerRoleFromRoute(row.reviewer_class);
  if (modelRole && classRole && modelRole !== classRole) return null;
  const routedRole = reviewerRoleFromRoute(metadata.reviewerModel);
  if (metadata.reviewerModel != null && !routedRole) return null;
  if (metadata.reviewerAttribution == null) return routedRole;
  try {
    const { identity } = validateReviewerAttribution(metadata.reviewerAttribution);
    return routedRole && routedRole !== identity ? null : identity;
  } catch {
    return null;
  }
}

function queueFollowUpForRecoveredPostedReview({
  rootDir,
  row,
  reviewRow = null,
  reviewPostedAt,
  defaultBaseBranch = 'main',
  defaultBaseBranchByRepo = {},
  summarizePRRemediationLedgerImpl = summarizePRRemediationLedger,
  resolveRoundBudgetForJobImpl = resolveRoundBudgetForJob,
  createFollowUpJobImpl = createFollowUpJob,
  resolveHandoffConfigImpl = () => resolveHandoffConfig({ getConfigImpl: getConfig }),
  signalFollowUpDaemonWakeImpl = signalFollowUpDaemonWake,
  reviewBodyHasScopeViolationFindingImpl = reviewBodyHasScopeViolationFinding,
  readSingleReviewDecisionImpl = readSingleReviewDecision,
} = {}) {
  const queueDecision = shouldQueueRecoveredPostedReviewFollowUp(row, {
    reviewBodyHasScopeViolationFindingImpl,
  });
  if (!queueDecision.queue) {
    return { queued: false, reason: queueDecision.reason };
  }

  const metadata = parseMetadataJson(row.metadata_json);
  if (metadata.verdictOnly === true) {
    return { queued: false, reason: 'exhausted-head-verdict-only' };
  }
  const repo = row.repo;
  const prNumber = Number(row.pr_number);
  const reviewBody = String(row.body_md || '');
  const linearTicketId = reviewRow?.linear_ticket || null;
  const revisionRef = row.head_sha || reviewRow?.reviewer_head_sha || reviewRow?.revision_ref || null;
  const priorLedger = summarizePRRemediationLedgerImpl(rootDir, { repo, prNumber });
  if (suppressFinalRoundFollowUp(priorLedger.commentOnlyFinalRoundPushedHeads, revisionRef, row.ended_at || row.started_at)) {
    return { queued: false, reason: 'comment-only-final-round-completed' };
  }
  const tierResolution = resolveRoundBudgetForJobImpl({ linearTicketId }, {
    rootDir,
    preferPersisted: false,
  });
  const latestMaxRounds = Number(priorLedger.latestMaxRounds);
  const elevatedPriorCap = Number.isInteger(latestMaxRounds) && latestMaxRounds > tierResolution.roundBudget
    ? latestMaxRounds
    : null;
  const classification = classifyFollowUpCriticality(reviewBody);
  // SINGLEREVIEW-01: the dead reviewer's single-review decision, read back
  // from its durable review-mode row. Only a PR with no completed rounds can
  // have had one; a miss means normal rounds.
  const capturedDecision = metadata.singleReview;
  const singleReview = Number(priorLedger.completedRoundsForPR || 0) === 0
    ? (capturedDecision?.applied === true ? capturedDecision
      : readSingleReviewDecisionImpl({ rootDir, repo, prNumber, headSha: row.head_sha || null, attemptNumber: row.attempt_number ?? null }))
    : null;
  const { jobPath, duplicateOf, settledClean } = createFollowUpJobImpl({
    rootDir,
    repo,
    prNumber,
    baseBranch: resolveRecoveredFollowUpBaseBranch(repo, {
      defaultBaseBranch,
      defaultBaseBranchByRepo,
    }),
    branch: metadata.branch || metadata.subjectContext?.branch || null,
    revisionRef,
    reviewerModel: row.reviewer_model || row.reviewer_class || reviewRow?.reviewer || null,
    reviewerRole: recoveredReviewerRole(metadata, row),
    builderTag: builderTagFromRecoveredPass(row),
    linearTicketId,
    reviewBody,
    reviewPostedAt,
    critical: classification.critical,
    verdictMode: VERDICT_MODE_ENFORCE,
    skipSettledAdvisories: true,
    riskClass: tierResolution.riskClass,
    priorCompletedRounds: priorLedger.completedRoundsForPR,
    ...(elevatedPriorCap ? { maxRemediationRounds: elevatedPriorCap } : {}),
    ...(singleReview?.applied === true ? { singleReview } : {}),
  });
  if (settledClean) return { queued: false, reason: 'settled-advisory-review' };
  // COMMENTCLOSE-01: the reviewer usually queued this same review already.
  if (duplicateOf) return { queued: false, reason: 'duplicate-review-follow-up', duplicateOf };

  let handoffWake = { attempted: false };
  try {
    const handoffConfig = resolveHandoffConfigImpl();
    if (handoffConfig.enabled && handoffConfig.reviewToRemediation) {
      const wake = signalFollowUpDaemonWakeImpl({
        rootDir,
        reason: 'recovered-review-to-remediation',
        repo,
        prNumber,
        headSha: revisionRef,
      });
      handoffWake = { attempted: true, ok: true, ...wake };
    }
  } catch (err) {
    handoffWake = {
      attempted: true,
      ok: false,
      error: err?.message || String(err),
    };
  }

  return { queued: true, jobPath, handoffWake };
}

function resolveRunningPassTimeoutSeconds(env = process.env, options = {}) {
  const raw = loadRoleConfig({
    env,
    topPath: options.topPath,
    modulePaths: options.modulePaths,
    loaderImpl: options.loaderImpl,
    contextKey: 'reviewer.running_pass_timeout_seconds',
  }).get(
    'reviewer.running_pass_timeout_seconds',
    DEFAULT_RUNNING_PASS_TIMEOUT_SECONDS
  );
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    return loadAwareTimeoutSeconds(DEFAULT_RUNNING_PASS_TIMEOUT_SECONDS, { maxSeconds: Infinity });
  }
  return loadAwareTimeoutSeconds(parsed, { maxSeconds: Infinity });
}

const ACTIVE_REVIEW_CLAIM_PREDICATE = `(
          (? IS NOT NULL AND reviewer_session_uuid = ?) OR
          (
            ? IS NULL AND
            reviewer_started_at IS NOT NULL AND
            ? IS NOT NULL AND
            julianday(?) >= julianday(reviewer_started_at) AND
            (? IS NULL OR reviewer_head_sha IS NULL OR reviewer_head_sha = ?)
          )
        )`;

function buildTimeoutFailureMessage({ thresholdSeconds, ageSeconds, reason = RUNNING_PASS_TIMEOUT_FAILURE_REASON, capExhausted = false } = {}) {
  const suffix = capExhausted
    ? `; infra auto-recovery cap exhausted`
    : '';
  return `[${RUNNING_PASS_TIMEOUT_FAILURE_CLASS}] Reviewer pass timed out while still running ` +
    `after ${ageSeconds}s (threshold=${thresholdSeconds}s, reason=${reason})${suffix}.`;
}

function reviewerProcessAlive(pgid) {
  if (!Number.isInteger(Number(pgid)) || Number(pgid) <= 0) return null;
  try { process.kill(-Number(pgid), 0); return true; } catch (err) {
    return err?.code === 'ESRCH' ? false : null;
  }
}

function reapRunningPassTimeouts({
  db,
  rootDir = process.cwd(),
  log = console,
  defaultBaseBranch = 'main',
  defaultBaseBranchByRepo = {},
  queueFollowUpForRecoveredPostedReviewImpl = queueFollowUpForRecoveredPostedReview,
  summarizePRRemediationLedgerImpl = summarizePRRemediationLedger,
  resolveRoundBudgetForJobImpl = resolveRoundBudgetForJob,
  createFollowUpJobImpl = createFollowUpJob,
  resolveHandoffConfigImpl = () => resolveHandoffConfig({ getConfigImpl: getConfig }),
  signalFollowUpDaemonWakeImpl = signalFollowUpDaemonWake,
  reviewBodyHasScopeViolationFindingImpl = reviewBodyHasScopeViolationFinding,
  recordReviewLatencyEventImpl = recordReviewLatencyEvent,
  isReviewerAlive = reviewerProcessAlive,
  verifyReviewerIdentity = verifyPgidIdentitySync,
  now = () => new Date(),
} = {}) {
  const thresholdSeconds = resolveRunningPassTimeoutSeconds();
  const idleSeconds = resolveReviewerIdleTimeoutSeconds();
  const ceilingConfig = resolveReviewerCeilingConfig();
  const rows = db.prepare(
    `SELECT pass_id, repo, pr_number, attempt_number, pass_kind, reviewer_class, reviewer_model,
            started_at, metadata_json, reasoning_effort, head_sha, gh_comment_id, body_captured_at, verdict, body_md
       FROM reviewer_passes
      WHERE status = 'running'
        AND ended_at IS NULL`
  ).all();

  const getReviewRow = db.prepare(
    `SELECT review_status, reviewer_session_uuid, reviewer_pgid, reviewer_started_at, reviewer_head_sha,
            revision_ref, reviewer, linear_ticket, infra_auto_recover_attempts, failure_message
       FROM reviewed_prs
      WHERE repo = ?
        AND pr_number = ?`
  );
  const releaseReviewClaim = db.prepare(
    `UPDATE reviewed_prs
        SET review_status = 'pending-upstream',
            failed_at = ?,
            failure_message = ?,
            reviewer_lease_expires_at = NULL,
            infra_auto_recover_attempts = COALESCE(infra_auto_recover_attempts, 0) + 1
      WHERE repo = ?
        AND pr_number = ?
        AND review_status = 'reviewing'
        AND ${ACTIVE_REVIEW_CLAIM_PREDICATE}
        AND COALESCE(infra_auto_recover_attempts, 0) < ?`
  );
  const failReviewClaimAtCap = db.prepare(
    `UPDATE reviewed_prs
        SET review_status = 'failed',
            failed_at = ?,
            failure_message = ?,
            reviewer_lease_expires_at = NULL
      WHERE repo = ?
        AND pr_number = ?
        AND review_status = 'reviewing'
        AND ${ACTIVE_REVIEW_CLAIM_PREDICATE}
        AND COALESCE(infra_auto_recover_attempts, 0) >= ?`
  );
  const recoverPostedReviewClaim = db.prepare(
    `UPDATE reviewed_prs
        SET review_status = 'posted',
            posted_at = ?,
            reviewer_head_sha = ?,
            failed_at = NULL,
            failure_message = NULL,
            quota_reset_at_utc = NULL,
            review_attempts = review_attempts + 1,
            reviewer_lease_expires_at = NULL,
            infra_auto_recover_attempts = 0
      WHERE repo = ?
        AND pr_number = ?
        AND review_status = 'reviewing'
        AND NULLIF(TRIM(?), '') IS NOT NULL
        AND ${ACTIVE_REVIEW_CLAIM_PREDICATE}`
  );
  const releaseUnsettledPostedReview = prepareReleaseUnsettledPostedReview(db);
  const recoverBouncedPostedReview = db.prepare(bouncedPostedReviewSettleSql(ACTIVE_REVIEW_CLAIM_PREDICATE));
  const updatePass = db.prepare(
    `UPDATE reviewer_passes
        SET ended_at = ?,
            status = 'failed',
            metadata_json = ?
      WHERE pass_id = ?
        AND status = 'running'
        AND ended_at IS NULL`
  );
  const completePostedPass = db.prepare(
    `UPDATE reviewer_passes
        SET ended_at = ?,
            status = 'completed',
            metadata_json = ?
      WHERE pass_id = ?
        AND status = 'running'
        AND ended_at IS NULL
        AND gh_comment_id IS NOT NULL
        AND gh_comment_id <> ''`
  );

  const getPassForSettlement = db.prepare(
    'SELECT status, ended_at, started_at, head_sha, metadata_json FROM reviewer_passes WHERE pass_id = ?'
  );
  const matchesRunningSnapshot = (pass, row) => pass?.status === 'running'
    && pass.ended_at === null && pass.started_at === row.started_at && pass.head_sha === row.head_sha
    && reviewerSessionUuidFromPass(pass) === reviewerSessionUuidFromPass(row);
  const settlePostedArtifactPass = db.transaction(({ row, endedAt, metadataJson }) => {
    const pass = getPassForSettlement.get(row.pass_id);
    if (!matchesRunningSnapshot(pass, row)) {
      return { passChanged: false, reviewChanged: false };
    }
    const recovery = parseMetadataJson(metadataJson);
    metadataJson = JSON.stringify({ ...parseMetadataJson(pass.metadata_json),
      recoveryClass: recovery.recoveryClass, recoveryReason: recovery.recoveryReason,
      recoveredAt: recovery.recoveredAt });
    const current = getReviewRow.get(row.repo, row.pr_number);
    let reviewChanged = false;
    if (current?.review_status === 'reviewing') {
      const reviewerSessionUuid = reviewerSessionUuidFromPass(row);
      const reviewResult = recoverPostedReviewClaim.run(
        endedAt,
        row.head_sha || null,
        row.repo,
        row.pr_number,
        row.head_sha || null,
        reviewerSessionUuid,
        reviewerSessionUuid,
        reviewerSessionUuid,
        row.started_at,
        row.started_at,
        row.head_sha || null,
        row.head_sha || null
      );
      reviewChanged = reviewResult.changes > 0;
      if (!reviewChanged) {
        const released = releaseUnsettledPostedReview.run(
          row.head_sha || null, row.repo, row.pr_number, reviewerSessionUuid);
        log.warn?.(`[watcher] posted-settlement-unmatched-recovery repo=${row.repo} pr=${row.pr_number} `
          + `released_to_pending=${released.changes === 1} source=reviewer-pass-reaper`);
      }
    } else if (
      (current?.review_status === 'failed' || current?.review_status === 'pending')
      && isDaemonBounceFailure(current)
    ) {
      // REVIEWBOUNCE-01: the bounced reviewer posted anyway. Settle in the same
      // transaction as the pass, exact head only.
      const reviewerSessionUuid = reviewerSessionUuidFromPass(row);
      const reviewResult = recoverBouncedPostedReview.run(
        endedAt,
        row.repo,
        row.pr_number,
        row.head_sha || null,
        row.head_sha || null,
        reviewerSessionUuid,
        reviewerSessionUuid,
        reviewerSessionUuid,
        row.started_at,
        row.started_at,
        row.head_sha || null,
        row.head_sha || null
      );
      reviewChanged = reviewResult.changes > 0;
    }

    const passResult = completePostedPass.run(endedAt, metadataJson, row.pass_id);
    return {
      passChanged: passResult.changes > 0,
      reviewChanged,
      reviewStatus: current?.review_status || null,
      reviewRow: current || null,
    };
  });

  const settleTimedOutPass = db.transaction(({ row, endedAt, metadataJson, failureMessage, capFailureMessage }) => {
    const pass = getPassForSettlement.get(row.pass_id);
    if (!matchesRunningSnapshot(pass, row)) {
      return { passChanged: false, reviewChanged: false };
    }
    // Only timeout fields come from the scan; retain attribution added since it.
    metadataJson = JSON.stringify({ ...parseMetadataJson(pass.metadata_json), ...parseMetadataJson(metadataJson) });
    const current = getReviewRow.get(row.repo, row.pr_number);
    if (current?.review_status === 'reviewing') {
      const infraAttempts = Number(current.infra_auto_recover_attempts || 0);
      const reviewerSessionUuid = reviewerSessionUuidFromPass(row);
      const statement = infraAttempts >= INFRA_AUTO_RECOVER_CAP
        ? failReviewClaimAtCap
        : releaseReviewClaim;
      const reviewResult = statement.run(
        endedAt,
        infraAttempts >= INFRA_AUTO_RECOVER_CAP ? capFailureMessage : failureMessage,
        row.repo,
        row.pr_number,
        reviewerSessionUuid,
        reviewerSessionUuid,
        reviewerSessionUuid,
        row.started_at,
        row.started_at,
        row.head_sha || null,
        row.head_sha || null,
        INFRA_AUTO_RECOVER_CAP
      );
      if (reviewResult.changes === 0) {
        return { passChanged: false, reviewChanged: false, reviewStatus: 'reviewing-owner-mismatch' };
      }
    }

    const passResult = updatePass.run(endedAt, metadataJson, row.pass_id);
    return {
      passChanged: passResult.changes > 0,
      reviewChanged: current?.review_status === 'reviewing',
      reviewStatus: current?.review_status || null,
    };
  });

  let reaped = 0;
  let reviewClaimsReleased = 0;
  let reviewClaimsFailed = 0;
  let postedReviewArtifactsRecovered = 0;
  let postedReviewArtifactFollowUpsQueued = 0;
  let postedReviewArtifactFollowUpsSkipped = 0;
  let postedReviewArtifactFollowUpsFailed = 0;
  function recordReapEvent(row, event) {
    try {
      recordReviewLatencyEventImpl(db, event);
    } catch (err) {
      // Recovery must never be rolled back or retried merely because its
      // observability write failed. The pass/status CAS remains authoritative.
      log.warn?.(
        `[watcher] reviewer-pass reap event write failed ${row.repo}#${row.pr_number} ` +
        `pass_id=${row.pass_id}: ${err?.message || err}`
      );
    }
  }
  for (const row of rows) {
    try {
      const startedMs = parseTimestampMs(row.started_at);
      if (startedMs == null) continue;
      const sessionUuid = reviewerSessionUuidFromPass(row);
      const currentReview = getReviewRow.get(row.repo, row.pr_number);
      const sameSession = sessionUuid && currentReview?.reviewer_session_uuid === sessionUuid;
      if (sameSession && isDaemonBounceFailure(currentReview)
        && (currentReview.review_status === 'reviewing'
          || (currentReview.reviewer_pgid && isReviewerAlive(currentReview.reviewer_pgid) !== false))) {
        // Bounce reconciliation owns this claim until it can check GitHub after
        // exit. A failed run record or an unreadable process probe is not exit.
        continue;
      }
      const postedReviewArtifact = hasPostedReviewArtifact(row);
      const bodyCapturedMs = parseTimestampMs(row.body_captured_at);
      const observedNow = now();
      const endedAt = postedReviewArtifact && bodyCapturedMs != null
        ? new Date(bodyCapturedMs).toISOString()
        : observedNow.toISOString();
      const ageSeconds = Math.floor((observedNow.getTime() - startedMs) / 1000);
      if (postedReviewArtifact) {
        const metadata = {
          ...parseMetadataJson(row.metadata_json),
          recoveryClass: POSTED_REVIEW_ARTIFACT_RECOVERY_CLASS,
          recoveryReason: POSTED_REVIEW_ARTIFACT_RECOVERY_REASON,
          recoveredAt: new Date().toISOString(),
        };
        const result = settlePostedArtifactPass.immediate({
          row,
          endedAt,
          metadataJson: JSON.stringify(metadata),
        });
        if (!result.passChanged) {
          log.warn?.(
            `[watcher] reviewer-pass reaper skipped posted artifact ${row.repo}#${row.pr_number} ` +
            `pass_id=${row.pass_id}: pass no longer running or artifact missing`
          );
          continue;
        }
        log.log(
          `[watcher] reviewer-pass reaper: pr=${row.repo}#${row.pr_number} reviewer=${row.reviewer_model || row.reviewer_class}\n` +
          `          pass_id=${row.pass_id} status running->completed reason=${POSTED_REVIEW_ARTIFACT_RECOVERY_REASON}\n` +
          `          age=${ageSeconds}s threshold=${thresholdSeconds}s review_claim=${result.reviewChanged ? 'posted' : 'unchanged'}`
        );
        if (result.reviewChanged) {
          try {
            const queued = queueFollowUpForRecoveredPostedReviewImpl({
              rootDir,
              row,
              reviewRow: result.reviewRow,
              reviewPostedAt: endedAt,
              defaultBaseBranch,
              defaultBaseBranchByRepo,
              summarizePRRemediationLedgerImpl,
              resolveRoundBudgetForJobImpl,
              createFollowUpJobImpl,
              resolveHandoffConfigImpl,
              signalFollowUpDaemonWakeImpl,
              reviewBodyHasScopeViolationFindingImpl,
            });
            if (queued?.queued) {
              postedReviewArtifactFollowUpsQueued++;
              log.log(
                `[watcher] reviewer-pass reaper queued recovered follow-up for ` +
                `${row.repo}#${row.pr_number} at ${queued.jobPath}`
              );
            } else {
              postedReviewArtifactFollowUpsSkipped++;
              log.warn?.(
                `[watcher] reviewer-pass reaper skipped recovered follow-up for ` +
                `${row.repo}#${row.pr_number}: ${queued?.reason || 'not-queued'}`
              );
            }
          } catch (err) {
            postedReviewArtifactFollowUpsFailed++;
            log.error?.(
              `[watcher] reviewer-pass reaper failed to queue recovered follow-up for ` +
              `${row.repo}#${row.pr_number}: ${err?.message || err}`
            );
          }
        }
        reaped++;
        postedReviewArtifactsRecovered++;
        recordReapEvent(row, {
          repo: row.repo,
          prNumber: row.pr_number,
          revisionRef: row.head_sha || null,
          eventType: 'reviewer_reattached',
          at: endedAt,
          source: 'reviewer-pass-reaper',
          sourceRef: String(row.pass_id),
          idempotencyKey: `reviewer-pass-reattached:${row.pass_id}`,
          reason: POSTED_REVIEW_ARTIFACT_RECOVERY_REASON,
          payload: { passId: row.pass_id, outcome: 'recovered-posted-review' },
        });
        continue;
      }
      const passMetadata = parseMetadataJson(row.metadata_json);
      // The CLI run record becomes terminal before post/freshness settlement ends.
      // The watcher owns this session until spawnReviewer finishes its settle.
      if (sessionUuid && inFlightReviewerSessions.has(sessionUuid)) continue;
      const heartbeatMs = parseTimestampMs(passMetadata.lastProgressAt);
      const hasHeartbeat = passMetadata.heartbeatSupported === true || heartbeatMs !== null;
      const ceilingSeconds = calculateReviewerCeilingSeconds({
        changedLines: passMetadata.changedLines,
        effort: passMetadata.reasoningEffort || row.reasoning_effort,
        ...ceilingConfig,
      });
      const runRecord = sessionUuid ? readReviewerRunRecord(rootDir, sessionUuid) : null;
      const ownsPass = sameSession || !currentReview;
      const pgid = Number(currentReview?.reviewer_pgid || runRecord?.pgid);
      let alive = ownsPass ? isReviewerAlive(pgid) : null;
      if (alive === true) {
        const identity = verifyReviewerIdentity(pgid, runRecord?.spawnedAt);
        // An unverified or reused pgid cannot keep an old claim alive forever.
        alive = identity.match ? true : identity.gone ? false : null;
      }
      const terminal = runRecord && TERMINAL_RUN_STATES.has(runRecord.state);
      const terminalAgeSeconds = Math.floor((observedNow.getTime() -
        (parseTimestampMs(runRecord?.lastHeartbeatAt) ?? startedMs)) / 1000);
      // Never release a claim while its process group is still alive. A quiet
      // GitHub post, rate-limit wait, or OAuth fallback is not a dead reviewer.
      if (ownsPass && alive === true) continue;
      // A completed CLI can still be in post-exit settlement after a watcher
      // bounce, when the in-memory session registry is empty.
      if (terminal && runRecord.state === 'completed' && terminalAgeSeconds < REVIEWER_SETTLE_GRACE_SECONDS) continue;
      // Reconcile can be capped on a busy poll. Keep the original one-hour
      // dead-process grace so a posted review can be found before requeueing.
      if (ownsPass && (alive === false || (terminal && runRecord.state !== 'completed')) &&
        ageSeconds < thresholdSeconds) continue;
      const reviewerGone = ownsPass && (alive === false ||
        (terminal && runRecord.state !== 'completed')) && ageSeconds >= thresholdSeconds;
      const idleAgeSeconds = Math.floor((observedNow.getTime() - (heartbeatMs ?? startedMs)) / 1000);
      const idleReapThresholdSeconds = idleReapSeconds(idleSeconds);
      const ceilingReapThresholdSeconds = ceilingReapSeconds(ceilingSeconds);
      // Unknown liveness gets an absolute ceiling backstop. Until then, a
      // quiet post, throttle, or OAuth fallback may still own the claim.
      if (currentReview?.review_status === 'reviewing' && ownsPass && alive === null &&
        !terminal && hasHeartbeat && ageSeconds < ceilingReapThresholdSeconds) continue;
      const failureReason = reviewerGone ? 'reviewer-dead'
        : hasHeartbeat && ageSeconds >= ceilingReapThresholdSeconds ? 'reviewer-ceiling'
          : hasHeartbeat && idleAgeSeconds >= idleReapThresholdSeconds ? 'reviewer-stalled'
            : !hasHeartbeat && ageSeconds >= thresholdSeconds ? 'running-pass-timeout-legacy' : null;
      if (!failureReason) continue;
      // The watcher reconciles held claims against GitHub before settling them.
      if (sameSession && currentReview.review_status === 'reviewing'
        && hasGeneratedReviewHygieneHold(rootDir, {
          repo: row.repo, prNumber: row.pr_number,
          headSha: currentReview.reviewer_head_sha, sessionUuid,
        })) continue;
      const effectiveThresholdSeconds = failureReason === 'reviewer-ceiling' ? ceilingReapThresholdSeconds
        : failureReason === 'reviewer-stalled' ? idleReapThresholdSeconds : thresholdSeconds;
      const failureMessage = buildTimeoutFailureMessage({ thresholdSeconds: effectiveThresholdSeconds, ageSeconds, reason: failureReason });
      const capFailureMessage = buildTimeoutFailureMessage({
        thresholdSeconds: effectiveThresholdSeconds,
        ageSeconds,
        reason: failureReason,
        capExhausted: true,
      });
      const metadata = {
        failureClass: RUNNING_PASS_TIMEOUT_FAILURE_CLASS,
        failureReason,
        timeoutThresholdSeconds: effectiveThresholdSeconds,
      };
      const result = settleTimedOutPass.immediate({
        row,
        endedAt,
        metadataJson: JSON.stringify(metadata),
        failureMessage,
        capFailureMessage,
      });
      if (!result.passChanged) {
        log.warn?.(
          `[watcher] reviewer-pass reaper skipped ${row.repo}#${row.pr_number} pass_id=${row.pass_id}: ` +
          `active review claim no longer matches pass start/head evidence`
        );
        continue;
      }
      if (result.reviewChanged) {
        const reviewRow = getReviewRow.get(row.repo, row.pr_number);
        if (['pending-upstream', 'failed'].includes(reviewRow?.review_status)) {
          recordCascadeFailure(rootDir, {
            repo: row.repo,
            prNumber: row.pr_number,
            failedAt: endedAt,
            failureClass: RUNNING_PASS_TIMEOUT_FAILURE_CLASS,
            headSha: row.head_sha || null,
            reviewerBuildId: passMetadata.reviewerBuildId,
            row: reviewRow,
            reviewerModel: row.reviewer_model || row.reviewer_class || null,
          });
          if (reviewRow.review_status === 'pending-upstream') reviewClaimsReleased++;
          else reviewClaimsFailed++;
        }
      }
      log.log(
        `[watcher] reviewer-pass reaper: pr=${row.repo}#${row.pr_number} reviewer=${row.reviewer_model || row.reviewer_class}\n` +
        `          pass_id=${row.pass_id} status running->failed reason=${failureReason}\n` +
        `          age=${ageSeconds}s threshold=${effectiveThresholdSeconds}s review_claim=${result.reviewChanged ? 'settled' : 'unchanged'}`
      );
      reaped++;
      recordReapEvent(row, {
        repo: row.repo,
        prNumber: row.pr_number,
        revisionRef: row.head_sha || null,
        eventType: 'reviewer_reaped',
        at: endedAt,
        source: 'reviewer-pass-reaper',
        sourceRef: String(row.pass_id),
        idempotencyKey: `reviewer-pass-reaped:${row.pass_id}`,
        reason: failureReason,
        payload: { passId: row.pass_id, outcome: result.reviewChanged ? 'capacity-released' : 'pass-only' },
      });
    } catch (err) {
      log.error(`[watcher] reviewer-pass reaper failed for ${row.repo}#${row.pr_number}:`, err);
    }
  }
  return {
    reaped,
    reviewClaimsReleased,
    reviewClaimsFailed,
    postedReviewArtifactsRecovered,
    postedReviewArtifactFollowUpsQueued,
    postedReviewArtifactFollowUpsSkipped,
    postedReviewArtifactFollowUpsFailed,
  };
}

async function pageOverduePendingReviews(options) {
  try {
    await scanOverduePendingReviews(options);
  } catch (error) {
    (options.log ?? console).warn(`[watcher] overdue pending review scan failed: ${error.message}`);
  }
}

async function scanOverduePendingReviews({ db, rootDir, hqRoot, repos, deliverAlert, readLivePr, stuckPageReadBudget, now = Date.now(), log = console }) {
  const watched = new Set(repos);
  if (watched.size === 0) return;
  ensureTtmOwnerSchema(db);
  const observedAt = new Date(now).toISOString();
  const flags = [];
  const rows = db.prepare(`
    SELECT repo, pr_number, COALESCE(NULLIF(revision_ref, ''), reviewer_head_sha) AS head_sha,
           reviewer_head_sha, pr_state, review_status, labels_json, quota_reset_at_utc,
           head_wait_started_at, rereview_requested_at, last_attempted_at, reviewed_at, failed_at,
           revision_ref, rereview_ci_admission_json
      FROM reviewed_prs AS pr
     WHERE pr_state = 'open' AND merged_at IS NULL AND is_draft = 0
       AND review_status IN ('pending', 'pending-upstream')
       AND NOT EXISTS (
         SELECT 1 FROM ttm_owner_state AS owner
          WHERE owner.repo = pr.repo AND owner.pr_number = pr.pr_number
            AND owner.head_sha = COALESCE(NULLIF(pr.revision_ref, ''), pr.reviewer_head_sha)
            AND owner.review_suppressed = 1
       )
       AND NOT EXISTS (
         SELECT 1 FROM ttm_stuck_pages AS page
          WHERE page.repo = pr.repo AND page.pr_number = pr.pr_number
            AND page.head_sha = COALESCE(NULLIF(pr.revision_ref, ''), pr.reviewer_head_sha)
       )
       AND NOT EXISTS (
         SELECT 1 FROM reviewer_passes AS pass
          WHERE pass.repo = pr.repo AND pass.pr_number = pr.pr_number
            AND pass.status = 'running' AND pass.ended_at IS NULL
       )`).all();
  const hasPassSinceRereview = db.prepare(`SELECT 1 FROM reviewer_passes
    WHERE repo = ? AND pr_number = ? AND pass_kind IN ('first-pass', 'rereview')
      AND julianday(started_at) >= julianday(?) LIMIT 1`);
  for (const row of rows) {
    const { repo, pr_number: prNumber, head_sha: headSha } = row;
    if (!headSha || !watched.has(repo) || isOperatorHeld(row.labels_json)) continue;
    const quotaReset = parseTimestampMs(row.quota_reset_at_utc);
    const quotaDeadline = quotaReset === null ? -Infinity : quotaReset + NEXT_ACTION_DEADLINE_MS.admission;
    if (now < quotaDeadline) continue;
    // The tracker owns the CI and reviewer deadlines for this unanswered request.
    if (currentRereviewCiAdmission(row) && !hasPassSinceRereview.get(repo, prNumber, row.rereview_requested_at)) continue;
    const lane = readNoProgressLane(rootDir, { repo, prNumber }, { logger: log });
    const selected = lane?.nextAction;
    if (selected?.head === headSha && (selected.actor !== 'reviewer' || selected.action !== 'review')) continue;
    const waitStarts = [row.head_wait_started_at, row.rereview_requested_at, row.last_attempted_at, row.failed_at, row.reviewed_at]
      .map(parseTimestampMs).filter(at => at !== null);
    const deadline = selected?.head === headSha ? parseTimestampMs(selected.deadline?.at) : null;
    const fallback = waitStarts.length ? Math.max(...waitStarts) + NEXT_ACTION_DEADLINE_MS.admission
      : quotaReset === null ? Infinity : quotaDeadline;
    const dueAt = Math.max(deadline ?? fallback, quotaDeadline);
    if (now < dueAt) continue;
    // This alert diagnoses a stalled admission in the review lane itself.
    const [{ ownership }] = attachTtmOwnership(db, [{
      repo, prNumber, headSha, prState: row.pr_state, reviewStatus: row.review_status,
      reviewedHeadSha: row.reviewer_head_sha, labels: row.labels_json, quotaResetAt: row.quota_reset_at_utc,
    }], { observedAt, rootDir, hqRoot });
    if (ownership.owner !== 'review-lane') continue;
    const deadlineAt = new Date(dueAt).toISOString();
    flags.push({ repo, prNumber, flagKind: 'review-admission-overdue', progressClass: 'stuck',
      details: { headSha, deadlineAt, stallReason: `pending without a running reviewer since deadline ${deadlineAt}` } });
  }
  if (flags.length === 0) return;
  await pageTtmStuckFlags(db, flags, { deliverAlertFn: deliverAlert, observedAt, readLivePr, stuckPageReadBudget, logger: log });
}

export {
  DEFAULT_RUNNING_PASS_TIMEOUT_SECONDS,
  idleReapSeconds,
  ceilingReapSeconds,
  POSTED_REVIEW_ARTIFACT_RECOVERY_CLASS,
  POSTED_REVIEW_ARTIFACT_RECOVERY_REASON,
  queueFollowUpForRecoveredPostedReview,
  pageOverduePendingReviews,
  resolveRunningPassTimeoutSeconds,
  reapRunningPassTimeouts,
  shouldQueueRecoveredPostedReviewFollowUp,
};
