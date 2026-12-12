import { isCurrentAuthoritativeFamilyReview, amaAuthoritativeReviewerLoginsForModel } from './ama/reviewer-authority.mjs';
import { carryHammerWithdrawals, createReviewCurrencyReader, rebaseCurrencyCovers } from './ama/review-currency.mjs';
import { hammerHeadOwnership } from './hammer-head-ownership.mjs';
import { readReviewCarryForwardRecord } from './review-carry-forward.mjs';
import { meteredExecFile } from './metered-gh.mjs';
import { classifyOperatorGatedFindings } from './ama/operator-label-gates.mjs';
import { readReviewFailureDecision } from './review-retry-exhaustion.mjs';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { writeFileAtomic } from './atomic-write.mjs';
import { resolveGateStatusContext } from './adversarial-gate-context.mjs';
import { DOCS_WITHDRAWAL_REASON } from './docs-only.mjs';
import {
  buildScopedOperatorApproval,
  classifyBlockingFindings,
  classifyNonBlockingFindings,
  findLatestFollowUpJobForPR,
  normalizeEffectiveReviewVerdict,
  normalizeFollowUpJobStatus,
  OPERATOR_APPROVED_LABEL,
  OPERATOR_SKIP_LABELS,
} from './follow-up-merge-agent.mjs';
import {
  ensureReviewStateSchema,
  getReviewRow,
  openReviewStateDb,
} from './review-state.mjs';
import { withSqliteBusyRetrySync } from './sqlite-busy-retry.mjs';
import { readCapturedPassForHead } from './captured-reviewer-pass.mjs';
import { reviewerFailureClassFromStoredRow } from './reviewer-failure-classification.mjs';
import { PUBLIC_HYGIENE_HOLD_FAILURE_CLASS } from './reviewer-outcomes.mjs';
import { REREVIEW_CI_BLOCKED_STATUS } from './review-statuses.mjs';
import {
  ARGUS_GATE_REASONS,
  ARGUS_VERDICT_STATES,
  resolveArgusSecurityVerdict,
} from './argus-security-verdict.mjs';
import { primaryReviewerQuotaCappedForRow } from "./reviewer-route-selection.mjs";
import { resolveFirstPassReviewBudgetSuppression, isExactHeadReviewRecoveryRequested } from './first-pass-review-suppression.mjs';
import { isBudgetExhaustedReviewSuppression, BUDGET_EXHAUSTED_CLOSURE_REASON } from './hamclose-review-admission.mjs';

import { normalizeGithubMergeability } from './github-mergeability.mjs';
import { extractNonBlockingFindingIdentities } from './kernel/remediation-reply.mjs';
import {
  adapterUnsupportedError,
  writeAdapterCommitStatus,
} from './github-adapter-client.mjs';
import {
  isFleetSelfRepairTrailerOnlyRereviewReason,
  parseFleetSelfRepairTrailerOnlyRereviewReason,
} from './fleet-self-repair-rereview.mjs';
import { isSettledReviewJob } from './follow-up-jobs.mjs';
import { findActiveRemediationJob } from './ama/active-remediation-job.mjs';
import { remediationJobOwnership } from './remediation-job-ownership.mjs';
import { remediationBudgetHandoffAllowed } from './remediation-round-recovery.mjs';
import { findCommentOnlyFinalRoundPushJob } from './comment-only-final-round.mjs';
import {
  blockingFindingIdentitiesFromBody,
  hammerWithdrawalsFromComments,
  readHammerWithdrawals,
  resolveHammerAdjudication,
} from './ama/hammer-adjudication.mjs';

const execFileAsync = promisify(execFile);

// Read-only rescue projection. Budget policy remains the watcher's admission
// policy; a persisted handoff survives restoration of the delivered review.
export function budgetExhaustedClosureEvidence({ rootDir, db, repo, prNumber, headSha, reviewRow, logger = console }) {
  if (!reviewRow || isExactHeadReviewRecoveryRequested(reviewRow)
    || isFleetSelfRepairTrailerOnlyRereviewReason(reviewRow.rereview_reason)) return null;
  // Rescue reads this same surface. An unpublished terminal attempt still
  // spends its ordinary round; a broader cycle ceiling cannot re-arm it.
  const job = findLatestFollowUpJobForPR(rootDir, { repo, prNumber, revisionRef: headSha });
  if (reviewRow.reviewer_head_sha === headSha && ['stopped', 'failed'].includes(job?.status)
    && remediationBudgetHandoffAllowed(job)
    && !findActiveRemediationJob(rootDir, { repo, prNumber }, { logger })) {
    return { headSha, owner: 'hammer', reason: 'budget-exhausted-closure' };
  }
  const suppression = resolveFirstPassReviewBudgetSuppression({ rootDir, db,
    domainId: 'code-pr', repoPath: repo, prNumber, currentHeadSha: headSha, reviewRow, logger });
  return isBudgetExhaustedReviewSuppression(suppression)
    || (reviewRow.revision_ref === headSha && reviewRow.rereview_reason === BUDGET_EXHAUSTED_CLOSURE_REASON)
    ? { headSha, owner: 'hammer', reason: 'budget-exhausted-closure' } : null;
}

const WATCHER_OWNED_HOLD_LABELS = new Set(['duplicate-family-hold']);
const ADVERSARIAL_GATE_OPERATOR_SKIP_LABELS = new Set(
  [...OPERATOR_SKIP_LABELS].filter((label) => !WATCHER_OWNED_HOLD_LABELS.has(label)),
);

const ADVERSARIAL_GATE_RECORD_DIR = ['data', 'adversarial-gate-status'];
const DESCRIPTION_MAX_CHARS = 140;

function sanitizePathSegment(value) {
  return String(value ?? '').replace(/[^A-Za-z0-9._-]/g, '-');
}

function gateRecordDir(rootDir) {
  return join(rootDir, ...ADVERSARIAL_GATE_RECORD_DIR);
}

function normalizePrNumber(prNumber) {
  const value = Number(prNumber);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Invalid PR number for adversarial gate status: ${prNumber}`);
  }
  return value;
}

function gateRecordPath(rootDir, { repo, prNumber, headSha }) {
  const safeSha = sanitizePathSegment(headSha || 'no-sha');
  return join(gateRecordDir(rootDir), `${gateRecordPrefix({ repo, prNumber })}${safeSha}.json`);
}

function readGateRecord(rootDir, { repo, prNumber, headSha }, readRecordImpl = readFileSync) {
  try {
    return JSON.parse(String(readRecordImpl(gateRecordPath(rootDir, { repo, prNumber, headSha }), 'utf8')));
  } catch {
    return null;
  }
}

function matchesPublishedDecision(record, decision) {
  if (!record || !decision) return false;
  return (
    record.context === decision.context &&
    record.state === decision.state &&
    record.description === decision.description &&
    record.reason === decision.reason &&
    Boolean(record.postedAt)
  );
}

function isoString(value) {
  if (value instanceof Date) return value.toISOString();
  return String(value || new Date().toISOString());
}

function durableGateDecision(decision, {
  repo,
  prNumber,
  headSha,
  env,
  now = () => new Date(),
} = {}) {
  const observedAt = decision?.observedAt ?? decision?.postedAt ?? isoString(now());
  const sourceRef = decision?.sourceRef
    ?? decision?.source?.sourceRef
    ?? `adversarial-gate:${repo}#${normalizePrNumber(prNumber)}:${headSha}`;
  return {
    ...decision,
    context: decision?.context || resolveGateStatusContext(env),
    observedAt,
    sourceRef,
  };
}

function gateRecordPrefix({ repo, prNumber }) {
  const safeRepo = sanitizePathSegment(String(repo ?? '').replace(/\//g, '__'));
  return `${safeRepo}-pr-${normalizePrNumber(prNumber)}-`;
}

function pruneGateRecordsForPR(rootDir, {
  repo,
  prNumber,
  keepHeadSha = null,
  readdirImpl = readdirSync,
  rmImpl = rmSync,
} = {}) {
  const dir = gateRecordDir(rootDir);
  const prefix = gateRecordPrefix({ repo, prNumber });
  const keepName = keepHeadSha
    ? `${prefix}${sanitizePathSegment(keepHeadSha)}.json`
    : null;
  let removed = 0;
  let scanned = [];
  try {
    scanned = readdirImpl(dir);
  } catch {
    return { removed };
  }
  for (const name of scanned) {
    if (!name.startsWith(prefix) || !name.endsWith('.json') || name === keepName) {
      continue;
    }
    rmImpl(join(dir, name), { force: true });
    removed += 1;
  }
  return { removed };
}

function deleteGateRecordsForPR(rootDir, coordinates) {
  return pruneGateRecordsForPR(rootDir, {
    ...coordinates,
    keepHeadSha: null,
  });
}

function normalizeLabelNames(labels) {
  if (!Array.isArray(labels)) return [];
  return labels
    .map((label) => {
      if (typeof label === 'string') return label.trim().toLowerCase();
      if (typeof label?.name === 'string') return label.name.trim().toLowerCase();
      return '';
    })
    .filter(Boolean);
}

function normalizeReviewStatus(status) {
  return String(status ?? '').trim().toLowerCase();
}

function reviewRowStatus(reviewRow) {
  return normalizeReviewStatus(reviewRow?.review_status ?? reviewRow?.reviewStatus);
}

function reviewRowReviewerHeadSha(reviewRow) {
  return reviewRow?.reviewer_head_sha ?? reviewRow?.reviewerHeadSha ?? null;
}

function extractReviewBodyFromRow(reviewRow) {
  return reviewRow?.reviewBody ?? reviewRow?.review_body ?? reviewRow?.review_text ?? null;
}

function parseTimestampMs(value) {
  if (!String(value ?? '').trim()) return null;
  const parsed = Date.parse(String(value).trim());
  return Number.isNaN(parsed) ? null : parsed;
}

function findCapturedReviewerPassForHead(rootDir, { repo, prNumber, headSha } = {}) {
  const normalizedHeadSha = String(headSha ?? '').trim();
  if (!repo || !prNumber || !normalizedHeadSha) return null;
  let db = null;
  try {
    db = openReviewStateDb(rootDir);
    return withSqliteBusyRetrySync(
      () => {
        ensureReviewStateSchema(db);
        return readCapturedPassForHead(db, { repo, prNumber, headSha: normalizedHeadSha });
      },
      { label: 'captured-reviewer-pass-for-head' },
    );
  } catch {
    return null;
  } finally {
    if (db) db.close();
  }
}

function capturedPassAnswersReReview(job, capturedPass) {
  if (!job?.reReview?.requested) return true;
  if (!capturedPass?.body_md) return false;
  const requestedMs = parseTimestampMs(
    job?.reReview?.requestedAt
      ?? job?.completedAt
      ?? job?.updatedAt
      ?? job?.createdAt
  );
  const capturedMs = parseTimestampMs(
    capturedPass?.body_captured_at
      ?? capturedPass?.ended_at
      ?? capturedPass?.started_at
  );
  if (requestedMs !== null && capturedMs !== null && capturedMs < requestedMs) {
    return false;
  }
  return true;
}

function effectiveGateReviewedHead(reviewedHead, headSha, reviewCarryForward, reviewCurrency) {
  if (!reviewedHead || !headSha) return headSha;
  const carriedForward = reviewCarryForward?.reviewedHead === reviewedHead
    && reviewCarryForward?.currentHead === headSha;
  return carriedForward || rebaseCurrencyCovers(reviewCurrency, reviewedHead, headSha) ? reviewedHead : headSha;
}

function reReviewRequestedMs(job) {
  return parseTimestampMs(job.reReview.requestedAt ?? job.completedAt);
}

// A settled advisory re-review writes no follow-up job. Use the posted row
// to identify the answer to the completed job's request, including when an
// existing carry-forward or rebase proof covers the live head.
function postedRowAnswersReReview(job, reviewRow, headSha) {
  if (normalizeFollowUpJobStatus(job?.status) !== 'completed' || job?.reReview?.requested !== true) return false;
  if (reviewRowStatus(reviewRow) !== 'posted' || !headSha) return false;
  if (String(reviewRowReviewerHeadSha(reviewRow) ?? '').trim() !== String(headSha).trim()) return false;
  const requestedMs = reReviewRequestedMs(job);
  const postedMs = parseTimestampMs(reviewRow?.posted_at ?? reviewRow?.postedAt);
  return requestedMs !== null && postedMs !== null && postedMs > requestedMs;
}

/**
 * Resolve a PR's settled review verdict + remediation-pending state from the
 * SAME canonical source `pickAdversarialGateStatus()` uses: the latest
 * follow-up job's review body when remediation ran (else the stored review
 * row), and the job status for remediation activity.
 *
 * The AMA closure path needs this because `reviewed_prs` has NO `last_verdict`
 * or `remediation_pending` columns — the AMA review-state builder read them off
 * the row, got `undefined` -> verdict `''` -> never in SETTLED_SUCCESS_VERDICTS
 * -> AMA reported `verdict-not-settled-success` for every PR and closed 0 ever
 * (the same phantom-column class as the `risk_class` fix in the AMA path). This
 * mirrors the gate's ordering: non-posted review rows and active or
 * queued-re-review remediation are NOT settled, and review-based authority is
 * only current when reviewer_head_sha matches the live head.
 *
 * FAIL-OPEN GUARD (`liveHeadReview`): the stored follow-up-job / review-row body
 * can be STALE relative to a fresh review posted on the SAME head. A completed
 * remediation job's `reviewBody` (a comment-only round) is not updated when a
 * later adversarial pass posts `Request changes` on the remediated head, so the
 * AMA closer read the stale comment-only body and fail-open merged PRs whose
 * live verdict was `Request changes` (#1824 / #1816, head trailers falsely
 * claimed `latest_review_settled_success`). When the caller supplies the live
 * latest reviews on `currentHeadSha`, those are AUTHORITATIVE and override the
 * stored body; a lookup failure fails closed (verdict ''). Callers that don't
 * pass `liveHeadReview` (e.g. the advisory gate path) keep the prior behavior.
 *
 * @param {{resolved: boolean, bodies?: string[]}=} options.liveHeadReview
 *        Live latest review bodies on `currentHeadSha`, newest-first. Omit to
 *        skip reconciliation. `{resolved:false}` (or malformed) => fail closed.
 * @returns {{verdict: string, remediationPending: boolean, reviewedHeadSha: string|null}}
 */
// Blocking-finding state for a return path that has NO authoritative body to
// classify (non-posted row, stale head, remediation-pending, live-lookup
// failure). The AMA gate fails closed on `unknown`; never synthesize `known:0`
// out of nothing.
const UNKNOWN_BLOCKERS = {
  operatorLabelFindings: null,
  blockingFindingState: 'unknown',
  blockingFindingCount: 0,
  nonBlockingFindingState: 'unknown',
  nonBlockingFindingCount: 0,
  // `null` = non-blocking finding identities could not be resolved. The AMA
  // coverage gate fails closed on a null identity list (no waiver). Never
  // synthesize `[]` out of an unresolved body — `[]` means "present section,
  // zero findings" and would be read as "coverage trivially satisfied".
  nonBlockingFindingIdentities: null,
  // HAMFINAL-01: `null` = blocking finding identities unresolved, so no
  // hammer withdrawal can resolve a finding of this body.
  blockingFindingIdentities: null,
};

/**
 * Classify standing blocking findings from the SAME authoritative body the
 * verdict is derived from, reusing the merge-agent classifier so the AMA-closer
 * path and the merge-agent path agree. An empty / `- None.` `## Blocking Issues`
 * section on a settled body resolves to `known: 0`; a populated section yields
 * `count >= 1`; a legacy `request-changes` body with no structured section stays
 * `unknown`. A missing/blank body fails closed to `unknown`.
 */
function classifyBlockersFromBody(body, verdict) {
  if (!String(body ?? '').trim()) return { ...UNKNOWN_BLOCKERS };
  const blocking = classifyBlockingFindings(body, { lastVerdict: verdict || null });
  const nonBlocking = classifyNonBlockingFindings(body, { lastVerdict: verdict || null });
  return {
    reviewBody: String(body),
    reviewBodySha256: createHash('sha256').update(String(body).trim()).digest('hex'),
    operatorLabelFindings: classifyOperatorGatedFindings(body),
    blockingFindingState: blocking.state,
    blockingFindingCount: blocking.count,
    nonBlockingFindingState: nonBlocking.state,
    nonBlockingFindingCount: nonBlocking.count,
    // Per-finding non-blocking identities (normalized titles) from the SAME
    // authoritative body the verdict + counts came from. `null` when the body
    // has no parseable non-blocking section → AMA coverage gate fails closed.
    nonBlockingFindingIdentities: extractNonBlockingFindingIdentities(body),
    // HAMFINAL-01: per-finding blocking identities, the same ones the hammer's
    // `withdrawn-by-hammer` adjudication records.
    blockingFindingIdentities: blockingFindingIdentitiesFromBody(body),
  };
}

// HAMFINAL-01 — operator decision 2026-10-10 after agent-os PR 7987:
//   "Hammers judgement is final"
// A request-changes review whose EVERY blocking finding the hammer withdrew on
// exact-head evidence is adjudicated, not unsettled: it must not hold the gate
// red, and it must never route to "operator decision required". A review with
// one finding still standing is unchanged (that finding is remediated or stays
// blocking).
function hammerAdjudicatedEveryBlocker(body, { reviewedHead, currentHead, hammerWithdrawals }) {
  if (!Array.isArray(hammerWithdrawals) || hammerWithdrawals.length === 0) return false;
  const verdict = normalizeEffectiveReviewVerdict(body);
  if (verdict !== 'request-changes') return false;
  return resolveHammerAdjudication(
    { ...classifyBlockersFromBody(body, verdict), reviewedHead, currentHead },
    hammerWithdrawals,
  ).allBlockingWithdrawn;
}

function normalizeComparableString(value) {
  return String(value ?? '').trim().toLowerCase();
}

function fallbackReviewReasonForJob(job) {
  return normalizeComparableString(
    job?.fallbackReason
      ?? job?.fallbackReviewReason
      ?? job?.reviewerModelFallback?.reason
      ?? job?.reviewerFallback?.reason
      ?? job?.trigger?.reason
      ?? job?.trigger?.fallbackReason
      ?? ''
  );
}

function isCompletedGeminiQuotaFallbackJob(job, status) {
  if (status !== 'completed') return false;
  if (normalizeComparableString(job?.reviewerModel ?? job?.reviewer_model) !== 'gemini') return false;
  return fallbackReviewReasonForJob(job) === 'primary-reviewer-quota-capped';
}

function isHeadChangeRereviewReason(reason) {
  const normalized = normalizeComparableString(reason);
  return (
    normalized.startsWith('auto-refresh: posted review on stale head')
    || isFleetSelfRepairTrailerOnlyRereviewReason(reason)
  );
}

// The head a head-change reason asked to have reviewed: the watcher's
// auto-refresh writes `current head is <12-char sha>`, FSR-06B `live=<sha>`.
function headChangeRereviewTargetHead(reason) {
  if (isFleetSelfRepairTrailerOnlyRereviewReason(reason)) {
    return parseFleetSelfRepairTrailerOnlyRereviewReason(reason).liveHeadSha;
  }
  return String(reason ?? '').match(/\bcurrent head is\s+([^\s;,.)]+)/i)?.[1] ?? null;
}

// Exact, or the watcher's abbreviated prefix of the full SHA.
function shaMatchesNamedHead(sha, namedHead) {
  const full = normalizeComparableString(sha);
  const named = normalizeComparableString(namedHead);
  if (!full || !named) return false;
  return full === named || (named.length >= 7 && full.startsWith(named));
}

// COMMENTCLOSE-02: `rereview_reason` is sticky. Posting the re-review it asked
// for does not clear it, so a head-change reason outlives its head change. It
// describes the CURRENT head change only while it names the head being gated
// and no review of that head has posted. Otherwise it is history, and the row
// resolves like any row whose reviewed head is what it is. A reason that names
// no parseable head is never current.
function isCurrentHeadChangeRereview(reviewRow, headSha) {
  const reason = reviewRow?.rereview_reason ?? reviewRow?.rereviewReason;
  if (!isHeadChangeRereviewReason(reason)) return false;
  const targetHead = headChangeRereviewTargetHead(reason);
  if (!shaMatchesNamedHead(headSha, targetHead)) return false;
  return !(reviewRowStatus(reviewRow) === 'posted'
    && shaMatchesNamedHead(reviewRowReviewerHeadSha(reviewRow), targetHead));
}

function followUpJobRevisionRef(job) {
  return String(
    job?.revisionRef
      ?? job?.currentRevisionRef
      ?? job?.subjectRef?.revisionRef
      ?? ''
  ).trim() || null;
}

function completedHeadChangeRereviewIsSettledClean({ latestJob, latestJobStatus, reviewRow, headSha }) {
  if (latestJobStatus !== 'completed') return false;
  if (latestJob?.reReview?.requested !== true) return false;
  if (!isCurrentHeadChangeRereview(reviewRow, headSha)) return false;
  const jobHead = followUpJobRevisionRef(latestJob);
  if (!headSha || !jobHead || String(jobHead) !== String(headSha)) return false;
  const verdict = normalizeEffectiveReviewVerdict(latestJob.reviewBody);
  if (verdict !== 'comment-only' && verdict !== 'approved') return false;
  const blocking = classifyBlockingFindings(latestJob.reviewBody, { lastVerdict: verdict || null });
  return blocking.state === 'known' && blocking.count === 0;
}

// Pick the verdict-bearing body out of a live-review lookup, failing closed when
// the lookup did not resolve. Shared by the current-head and final-round paths.
function liveReviewVerdict(liveHeadReview) {
  if (!liveHeadReview || liveHeadReview.resolved !== true || !Array.isArray(liveHeadReview.bodies)) return null;
  for (const liveBody of liveHeadReview.bodies) {
    const candidate = String(normalizeEffectiveReviewVerdict(liveBody) || '').toLowerCase();
    if (candidate) return { verdict: candidate, body: liveBody };
  }
  return { verdict: '', body: '' };
}

// COMMENTCLOSE-01: a comment-only final round always moves the head, so after it
// pushes, the live head never equals the reviewed head and the settled verdict
// read below returns unknown — the AMA hand-off could never fire. When (and only
// when) the caller supplies recorded final-round pushes and the live head is
// EXACTLY one of them for this row's reviewed head, resolve the verdict and
// blockers from the reviewed head's review. `reviewedHeadSha` stays the reviewed
// head, so every merge predicate still sees `stale-review-head`: this proves
// nothing about the pushed head except that it is the final round's own push.
// A human push, or any other descendant, matches no record and fails closed.
function resolveCommentOnlyFinalRoundVerdict(rootDir, {
  repo, prNumber, reviewedHeadSha, currentHeadSha, commentOnlyFinalRoundPushes,
  finalRoundJobFinder, latestJobFinder, liveHeadReview,
}) {
  const recorded = Array.isArray(commentOnlyFinalRoundPushes) && commentOnlyFinalRoundPushes.some((entry) => (
    entry?.reviewedHead === reviewedHeadSha && entry?.workerPushedHeadSha === currentHeadSha
  ));
  const finalRoundJob = recorded
    ? finalRoundJobFinder(rootDir, { repo, prNumber, reviewedHead: reviewedHeadSha, workerPushedHeadSha: currentHeadSha })
    : null;
  if (!finalRoundJob) return null;
  const pendingJob = latestJobFinder(rootDir, { repo, prNumber, revisionRef: currentHeadSha });
  const pendingStatus = normalizeFollowUpJobStatus(pendingJob?.status);
  if ((pendingStatus === 'pending' || pendingStatus === 'in-progress') && remediationJobOwnership(pendingJob).live) {
    return { verdict: '', remediationPending: true, reviewedHeadSha, ...UNKNOWN_BLOCKERS };
  }
  // The live reconcile fetches the latest review on the REVIEWED head: a later
  // Request changes on that head still wins over the stored Comment only body.
  const live = liveHeadReview === undefined ? null : liveReviewVerdict(liveHeadReview);
  if (liveHeadReview !== undefined && !live) {
    return { verdict: '', remediationPending: false, reviewedHeadSha, ...UNKNOWN_BLOCKERS };
  }
  const body = live ? live.body : finalRoundJob.reviewBody;
  const verdict = live ? live.verdict : String(normalizeEffectiveReviewVerdict(body) || '').toLowerCase();
  return {
    verdict,
    remediationPending: false,
    reviewedHeadSha,
    commentOnlyFinalRoundPush: true,
    evidenceVersion: createHash('sha256').update(String(body || '')).digest('hex'),
    ...classifyBlockersFromBody(body, verdict),
  };
}

// The gate is re-evaluated every watcher/closer tick; warn once per
// (PR, pushed head, reason) instead of once per tick.
const overriddenHeadChangeRereviewWarnings = new Set();
const OVERRIDDEN_HEAD_CHANGE_REREVIEW_WARNING_CAP = 1000;

function warnOverriddenHeadChangeRereview(logger, { repo, prNumber, reviewedHeadSha, currentHeadSha, reviewRow }) {
  const reason = reviewRow?.rereview_reason ?? reviewRow?.rereviewReason;
  const key = `${repo}#${prNumber}@${currentHeadSha}|${reason}`;
  if (overriddenHeadChangeRereviewWarnings.has(key)) return;
  if (overriddenHeadChangeRereviewWarnings.size >= OVERRIDDEN_HEAD_CHANGE_REREVIEW_WARNING_CAP) {
    overriddenHeadChangeRereviewWarnings.clear();
  }
  overriddenHeadChangeRereviewWarnings.add(key);
  logger?.warn?.(
    `[adversarial-gate] comment-only-final-round-overrides-rereview: repo=${repo} pr=#${prNumber} `
      + `reviewed=${reviewedHeadSha} pushed=${currentHeadSha} rereview_reason=${JSON.stringify(reason)}; `
      + 'the recorded final-round push resolves the verdict, and the unanswered re-review of the pushed head is skipped',
  );
}

function resolveSettledReviewVerdict(
  rootDir,
  {
    repo,
    prNumber,
    reviewRow = null,
    currentHeadSha = null,
    latestJobFinder = findLatestFollowUpJobForPR,
    capturedReviewerPassFinder = findCapturedReviewerPassForHead,
    liveHeadReview = undefined,
    commentOnlyFinalRoundPushes = null,
    finalRoundJobFinder = findCommentOnlyFinalRoundPushJob,
    logger = console,
  } = {}
) {
  const reviewedHeadSha = reviewRowReviewerHeadSha(reviewRow);
  const reviewStatus = reviewRowStatus(reviewRow);
  const isHeadChangeRereview = isCurrentHeadChangeRereview(reviewRow, currentHeadSha);
  const isQuotaCapped = primaryReviewerQuotaCappedForRow(reviewRow);
  if (reviewStatus !== 'posted' && !isQuotaCapped && !(reviewStatus === 'pending' && isHeadChangeRereview)) {
    return { verdict: '', remediationPending: false, reviewedHeadSha, ...UNKNOWN_BLOCKERS };
  }
  if (currentHeadSha && reviewedHeadSha && String(reviewedHeadSha) !== String(currentHeadSha)) {
    if (!isQuotaCapped) {
      // COMMENTCLOSE-02: the recorded final-round push is checked BEFORE the
      // head-change flag. `rereview_reason` is sticky row state that can still
      // describe the head change that led to the reviewed head; the final
      // round's own push is a different head change, and its evidence is the
      // recorded job.
      const finalRound = reviewStatus === 'posted' && commentOnlyFinalRoundPushes
        ? resolveCommentOnlyFinalRoundVerdict(rootDir, {
          repo, prNumber, reviewedHeadSha, currentHeadSha, commentOnlyFinalRoundPushes,
          finalRoundJobFinder, latestJobFinder, liveHeadReview,
        })
        : null;
      if (finalRound) {
        // A reason naming the pushed head that no posted review has answered
        // is a re-review request the final round now outranks. Merge still
        // waits on exact-head HAM validation; make the skipped request visible.
        if (isHeadChangeRereview) {
          warnOverriddenHeadChangeRereview(logger, { repo, prNumber, reviewedHeadSha, currentHeadSha, reviewRow });
          return { ...finalRound, overrodeHeadChangeRereview: true };
        }
        return finalRound;
      }
      if (!isHeadChangeRereview) {
        return { verdict: '', remediationPending: false, reviewedHeadSha, ...UNKNOWN_BLOCKERS };
      }
    }
  }

  const latestJobQuery = { repo, prNumber };
  if (currentHeadSha && !isHeadChangeRereview) {
    latestJobQuery.revisionRef = currentHeadSha;
  }
  const latestJob = latestJobFinder(rootDir, latestJobQuery);
  const latestJobStatus = normalizeFollowUpJobStatus(latestJob?.status);
  if ((latestJobStatus === 'pending' || latestJobStatus === 'in-progress') && remediationJobOwnership(latestJob).live) {
    return { verdict: '', remediationPending: true, reviewedHeadSha, ...UNKNOWN_BLOCKERS };
  }
  const currentHeadCapturedPass = (
    reviewStatus === 'posted'
      && currentHeadSha
      && reviewedHeadSha
      && String(reviewedHeadSha) === String(currentHeadSha)
      && typeof capturedReviewerPassFinder === 'function'
  )
    ? capturedReviewerPassFinder(rootDir, { repo, prNumber, headSha: currentHeadSha })
    : null;
  if (
    latestJobStatus === 'completed'
      && latestJob?.reReview?.requested === true
      && !capturedPassAnswersReReview(latestJob, currentHeadCapturedPass)
  ) {
    return { verdict: '', remediationPending: true, reviewedHeadSha, ...UNKNOWN_BLOCKERS };
  }
  if (isQuotaCapped && latestJob) {
    if (!isCompletedGeminiQuotaFallbackJob(latestJob, latestJobStatus)) {
      return { verdict: '', remediationPending: false, reviewedHeadSha, ...UNKNOWN_BLOCKERS };
    }
  }

  // Live-review reconciliation: when supplied, the live latest review on the
  // current head wins over the (possibly stale) stored body. Fail closed if the
  // lookup did not resolve or returned no verdict-bearing review on this head.
  // The blocking-findings classification is derived from the SAME live body the
  // verdict came from so the two can never disagree.
  if (liveHeadReview !== undefined) {
    const live = liveReviewVerdict(liveHeadReview);
    if (!live) {
      return { verdict: '', remediationPending: false, reviewedHeadSha, ...UNKNOWN_BLOCKERS };
    }
    return {
      verdict: live.verdict,
      evidenceVersion: createHash('sha256').update(String(live.body || '')).digest('hex'),
      remediationPending: false,
      reviewedHeadSha,
      ...classifyBlockersFromBody(live.body, live.verdict),
    };
  }

  const body = currentHeadCapturedPass?.body_md
    ?? (latestJob
      ? latestJob.reviewBody
      : extractReviewBodyFromRow(reviewRow));
  const verdict = String(normalizeEffectiveReviewVerdict(body) || '').toLowerCase();
  const settledReviewedHeadSha = currentHeadCapturedPass?.head_sha || (latestJob
    ? (latestJob.revisionRef || latestJob.currentRevisionRef || latestJob.subjectRef?.revisionRef || null)
    : reviewedHeadSha);
  return {
    verdict,
    evidenceVersion: createHash('sha256').update(String(body || '')).digest('hex'),
    remediationPending: false,
    reviewedHeadSha: settledReviewedHeadSha,
    ...classifyBlockersFromBody(body, verdict),
  };
}

/**
 * Return only the head SHA proven by the settled review source. Falling back to
 * the live/current PR head when this is absent would defeat the stale-review
 * guard and let AMA close a commit that was never proven reviewed.
 */
function resolveProvenReviewedHead(settledReview) {
  return settledReview?.reviewedHeadSha || null;
}

function truncateDescription(description) {
  const text = String(description ?? '').trim().replace(/\s+/g, ' ');
  if (text.length <= DESCRIPTION_MAX_CHARS) return text;
  return `${text.slice(0, DESCRIPTION_MAX_CHARS - 1).trimEnd()}…`;
}

function makeDecision(state, description, reason, context, extra = null) {
  return {
    context,
    state,
    description: truncateDescription(description),
    reason,
    // `state: 'success'` answers "may the merge button be pressed?", NOT "did review
    // converge?". Those diverge whenever the PIPELINE gives up while findings are
    // still standing, and consumers that conflate them merge over real findings.
    // `operatorDecisionRequired` is the machine-readable difference.
    operatorDecisionRequired: Boolean(extra?.operatorDecisionRequired),
    ...(extra?.operatorLabelGates?.length ? { operatorLabelGates: extra.operatorLabelGates } : {}),
  };
}

// Reaching a give-up branch means the settled-clean verdicts already returned above,
// so the verdict here is either request-changes or absent. Say which.
function describeUnsettledVerdict(normalizedVerdict) {
  if (normalizedVerdict === 'request-changes') return 'last verdict: Request-changes';
  if (!normalizedVerdict) return 'last verdict: missing';
  return `last verdict: ${normalizedVerdict}`;
}

function reviewerFailureClass(reviewRow) {
  return reviewerFailureClassFromStoredRow(reviewRow);
}

function hasMinimumOperatorApprovalFields(operatorApproval, currentHeadSha = null) {
  if (!operatorApproval) return false;
  if (!operatorApproval.actor || String(operatorApproval.actor).trim().toLowerCase() === 'unknown') return false;
  if (!operatorApproval.headSha) return false;
  if (!currentHeadSha || String(operatorApproval.headSha) !== String(currentHeadSha)) return false;
  if (!operatorApproval.labelEventId && !operatorApproval.labelEventNodeId) return false;
  if (!operatorApproval.createdAt) return false;
  return true;
}

function pickAdversarialGateStatus({
  reviewRow = null,
  latestJob = null,
  operatorApproval = null,
  labels = [],
  headSha = null,
  argusVerdict = null,
  env = process.env,
  settledReview = null,
  hasActiveSamePrRemediation = false,
  hammerWithdrawals = [],
  reviewCurrency = null,
  reviewCarryForward = null,
  closerProducedHead = null,
  postedReReview = null,
  capturedReview = null,
  liveHeadReview = undefined,
} = {}) {
  const context = resolveGateStatusContext(env);
  let operatorLabelGates = [];
  const decide = (state, description, reason, extra = null) =>
    makeDecision(state, description, reason, context, {
      ...(operatorLabelGates.length ? { operatorLabelGates } : {}), ...extra,
    });
  if (reviewCurrency?.current === false) return decide('pending',
    `No merge: missing HAM provenance / patch proof ${reviewCurrency.reviewedHead} -> ${reviewCurrency.currentHead}`,
    'review-currency-unproven');
  const hammerAdjudicated = (body) => hammerAdjudicatedEveryBlocker(body, {
    reviewedHead: reviewRow?.reviewer_head_sha || headSha,
    currentHead: headSha,
    hammerWithdrawals,
  });
  const decideHammerAdjudicated = () => decide(
    'success',
    'Every blocking finding was withdrawn with exact-head evidence; no re-review is required.',
    'hammer-adjudicated'
  );

  if (normalizeLabelNames(labels).some((label) => ADVERSARIAL_GATE_OPERATOR_SKIP_LABELS.has(label))) {
    return decide(
      'failure',
      'Explicit operator skip label blocks adversarial gate.',
      'operator-skip-label'
    );
  }

  if (hasMinimumOperatorApprovalFields(operatorApproval, headSha)) {
    return decide(
      'success',
      'Scoped operator override approves the current head.',
      'operator-approved'
    );
  }

  const reviewStatus = reviewRowStatus(reviewRow);
  const argusOwnsReview = reviewStatus === 'argus-security-queued';

  // ASR-06 — blocking authority, and it runs BEFORE the review-row branches.
  //
  // Placed here because an Argus block must not depend on what the adversarial
  // lane concluded. The additive case is the reason: a human PR that adds a
  // dependency gets its normal code review, that review goes clean because it
  // was reading the diff and not the lockfile, and without this the gate would
  // publish `success` over a `high` install-script finding. Argus is the only
  // thing that looked; its answer has to outrank a clean review from something
  // that was looking elsewhere.
  //
  // For Argus-owned rows, silence is still fail-closed below: the bot PR has no
  // ordinary reviewer to fall back to. For routable PRs, however, the additive
  // queue must not turn into a second mandatory reviewer until the fleet has a
  // real PR-security consumer for that queue. A completed high-severity Argus
  // result still outranks the ordinary review; an unanswered additive job does
  // not starve a clean, routable PR behind a lane nobody is operating.
  //
  // Below the operator override deliberately: a scoped, head-pinned operator
  // approval remains the documented escape hatch, and a security finding an
  // operator has explicitly looked at and accepted is a decision, not a bypass.
  if (
    argusVerdict?.blocks === true
    && (
      argusOwnsReview
      || argusVerdict.state === ARGUS_VERDICT_STATES.BLOCKED
    )
  ) {
    return decide(
      'failure',
      argusVerdict.summary,
      ARGUS_GATE_REASONS[argusVerdict.state] || 'argus-security-blocked',
      { operatorDecisionRequired: argusVerdict.state !== ARGUS_VERDICT_STATES.BLOCKED }
    );
  }

  // Additive Argus jobs no longer hold routable PRs while unanswered. The queue
  // was added before a general PR-security consumer existed, and treating
  // `queued`/`in_progress`/`stalled` as a required second review starved normal
  // code-review PRs behind filesystem records no daemon would drain. The
  // completed blocking-result path above remains global.
  if (
    argusOwnsReview
    &&
    argusVerdict
    && argusVerdict.satisfiesGate !== true
    && argusVerdict.state !== ARGUS_VERDICT_STATES.MISSING
  ) {
    return decide(
      'pending',
      argusVerdict.summary,
      ARGUS_GATE_REASONS[argusVerdict.state] || 'argus-security-review-pending'
    );
  }

  if (!reviewRow) {
    return decide('pending', 'Adversarial review has not posted yet.', 'review-not-posted');
  }

  const latestJobStatus = normalizeFollowUpJobStatus(latestJob?.status);
  const reviewedHead = reviewRowReviewerHeadSha(reviewRow);
  const effectiveReviewedHead = effectiveGateReviewedHead(reviewedHead, headSha, reviewCarryForward, reviewCurrency);
  const postedRowAnswersRequest = postedRowAnswersReReview(latestJob, reviewRow, effectiveReviewedHead);
  const capturedBody = String(postedReReview?.headSha ?? '').trim() === String(effectiveReviewedHead ?? '').trim()
    ? postedReReview?.body : null;
  const postedReReviewBody = postedRowAnswersRequest
    ? (typeof capturedBody === 'string' && capturedBody.trim() ? capturedBody : extractReviewBodyFromRow(reviewRow))
    : null;
  const reReviewFulfilled = typeof postedReReviewBody === 'string' && postedReReviewBody.trim() !== '';
  // A live verdict can supersede the stored re-review. Explicitly unresolved
  // exact-head evidence holds the gate until the live read can be verified.
  const liveReReview = reReviewFulfilled && liveHeadReview !== undefined && effectiveReviewedHead === headSha
    ? liveReviewVerdict(liveHeadReview) ?? { verdict: '', body: '' }
    : reReviewFulfilled && reviewCurrency?.current && settledReview?.reviewedHeadSha === effectiveReviewedHead
      ? { verdict: settledReview.verdict, body: settledReview.reviewBody }
      : null;

  // Registered waivers remain visible during active remediation.
  let labelFindings = null;
  if (reReviewFulfilled) {
    labelFindings = classifyOperatorGatedFindings(liveReReview ? liveReReview.body : postedReReviewBody);
  } else if (!postedRowAnswersRequest && reviewStatus === 'posted' && headSha && reviewedHead === headSha) {
    labelFindings = (settledReview?.reviewedHeadSha === headSha && settledReview?.operatorLabelFindings)
      || classifyOperatorGatedFindings((latestJob?.revisionRef === headSha && latestJob.reviewBody)
        || extractReviewBodyFromRow(reviewRow));
  }
  operatorLabelGates = labelFindings?.gated.map(({ check, label, reason }) => ({ check, label, reason })) || [];
  if (hasActiveSamePrRemediation) {
    return decide('pending', 'Remediation is in progress for this PR.', 'remediation-in-progress');
  }

  if (reviewStatus === 'pending') {
    if (completedHeadChangeRereviewIsSettledClean({ latestJob, latestJobStatus, reviewRow, headSha })) {
      return decide(
        'success',
        'Non-blocking adversarial review is settled; queued head-change revalidation is advisory.',
        'review-settled-head-change-rereview'
      );
    }
    if (latestJobStatus === 'completed' && latestJob?.reReview?.requested === true) {
      return decide('pending', 'Queued re-review has not posted yet.', 'rereview-queued');
    }
    return decide('pending', 'Adversarial review is queued.', 'review-queued');
  }
  if (reviewStatus === 'reviewing') {
    return decide('pending', 'Adversarial review is in progress.', 'review-in-progress');
  }
  if (reviewStatus === 'pending-upstream') {
    const failureClass = reviewerFailureClass(reviewRow);
    if (failureClass === 'reviewer-timeout') {
      return decide('pending', 'Adversarial reviewer timed out; retry is pending.', 'reviewer-timeout-retry-pending');
    }
    if (failureClass === 'launchctl-bootstrap') {
      return decide('pending', 'Claude reviewer bootstrap failed; retry is pending.', 'reviewer-bootstrap-retry-pending');
    }
    if (failureClass === 'cascade') {
      return decide('pending', 'Adversarial reviewer hit an upstream cascade; retry is pending.', 'reviewer-cascade-retry-pending');
    }
    return decide('pending', 'Adversarial review retry is pending.', 'review-retry-pending');
  }
  if (reviewStatus === REREVIEW_CI_BLOCKED_STATUS) {
    return decide(
      'pending',
      'Re-review is parked until the PR head has green external CI or remediation is requeued.',
      'rereview-ci-blocked'
    );
  }
  if (reviewStatus === 'fast_merge_skipped') {
    return decide(
      'pending',
      'Fast-merge review skip is recorded for this head.',
      'fast-merge-skipped'
    );
  }
  if (reviewStatus === 'malformed') {
    return decide('failure', 'Adversarial review ledger is malformed.', 'review-malformed');
  }
  // `argus-security-queued` is what a bot-authored (or otherwise
  // security-surfaced, unroutable) PR carries: Argus owns the row.
  //
  // ASR-04 parked this at an unconditional `pending` because there was no
  // verdict to read yet. ASR-06 supplies one, so the branch now resolves against
  // the job for THIS head. The property ASR-04 established is unchanged and is
  // still the reason the default is `pending`: a tree no reviewer has read must
  // never publish "the adversarial gate is satisfied" (SEN-02 blind-vs-ok).
  // What changed is that a review which HAS returned is no longer ignored.
  if (reviewStatus === 'argus-security-queued') {
    // Argus OWNS this row. A bot PR carries no worker-class prefix, so no
    // adversarial reviewer will ever be resolved for it — the Argus verdict is
    // not one input among several, it is the whole review. That is what makes
    // `approved` green here and only here: for a routable PR the same verdict
    // is additive and falls through to the normal flow below.
    //
    // The blocking states never reach this branch; they returned above.
    const state = argusVerdict?.state ?? ARGUS_VERDICT_STATES.MISSING;
    const reason = ARGUS_GATE_REASONS[state] || 'argus-security-review-queued';

    if (state === ARGUS_VERDICT_STATES.APPROVED) {
      return decide('success', argusVerdict.summary, reason);
    }

    // Everything else holds at `pending`: queued, in progress, needs
    // verification, a record we cannot read, or no job yet for this head.
    //
    // `needs_verification` sits here rather than in the blocking set on
    // purpose. It is not a `high` finding, and the operator's rule is that only
    // `high` blocks — but SPEC.md is equally explicit that it is not an
    // approval. It reports missing or stale EVIDENCE, so it belongs with the
    // unanswered questions: it holds the merge without asserting a defect, and
    // supplying the verification clears it.
    //
    // `missing` reaching this branch means the row says Argus owns the PR but no
    // job exists for THIS head — an enqueue that has not confirmed yet, or a head
    // that just advanced past the reviewed one. Both are "not yet", never "fine".
    const description = state === ARGUS_VERDICT_STATES.MISSING
      ? 'Argus security review is queued for this PR.'
      : argusVerdict.summary;
    return decide('pending', description, reason);
  }
  // Legacy, and legacy-only. ASR-04 stopped writing this status; rows that still
  // carry it are pre-ASR-04 strandings the backfill has not reached yet, rows a
  // reopened PR carried back into the open set, or rows written while the
  // ADVERSARIAL_ARGUS_SECURITY_ROUTE kill switch was off. Left mapped rather than
  // deleted because a status that still EXISTS on disk and no longer matches any
  // branch would fall through to the generic unknown-verdict `failure` at the
  // bottom of this function, which says something false about why.
  if (reviewStatus === 'unroutable-bot-author') {
    return decide(
      'failure',
      'Adversarial review cannot route a bot-authored PR without a worker prefix.',
      'review-unroutable-bot-author'
    );
  }

  // Stale-review-head guard. Stored review rows can intentionally publish a
  // green, operator-decides gate even when the reviewer never posted a clean
  // verdict (for example infra `failed` / `failed-orphan` rows), so the head
  // comparison must run before any stored-state branch that can return
  // `success`, not only before settled posted verdict handling. When the PR's
  // live head advances past the row's reviewer_head_sha, the stored outcome no
  // longer describes the tree being merged; report pending until the watcher
  // refreshes/re-reviews the current head.
  //
  // Fall through when either side is unknown: a null `headSha` means the caller
  // didn't supply a live head to compare, and a null `reviewer_head_sha` means a
  // legacy row predating that column. Operator override (`operator-approved`,
  // handled above) already pins to the current head, so it is unaffected.
  const publicHygieneHeld = reviewStatus === 'failed'
    && reviewerFailureClass(reviewRow) === PUBLIC_HYGIENE_HOLD_FAILURE_CLASS;
  const primaryReviewerQuotaCapped = primaryReviewerQuotaCappedForRow(reviewRow);
  const primaryRowIsStale = Boolean(headSha && reviewedHead && String(reviewedHead) !== String(headSha));
  const settledReviewedHead = resolveProvenReviewedHead(settledReview);
  const settledReviewMatchesHead = Boolean(
    headSha
    && settledReviewedHead
    && String(settledReviewedHead) === String(headSha)
  );

  if (primaryReviewerQuotaCapped && (!primaryRowIsStale || settledReviewMatchesHead)) {
    const primaryModel = reviewRow.reviewer_model || 'unknown';
    const fallbackModel = 'gemini';
    const statusPart = reviewStatus === 'skipped' ? 'skipped:quota' : 'failed:quota';

    if (settledReviewMatchesHead && settledReview?.verdict) {
      if (settledReview.verdict === 'comment-only' || settledReview.verdict === 'approved') {
        console.log(`[watcher] gate-settle: pr=#${reviewRow.pr_number} primary=${primaryModel}(${statusPart}) fallback=${fallbackModel}(${settledReview.verdict})\n          -> settled-success via fallback (primary quota-capped, fallback verdict adopted)`);
        return decide(
          'success',
          `Settled-success via fallback (primary quota-capped, fallback verdict adopted).`,
          'settled-success-fallback'
        );
      }
      if (settledReview.verdict === 'request-changes') {
        if (resolveHammerAdjudication(
          { ...settledReview, reviewedHead: settledReviewedHead, currentHead: headSha },
          hammerWithdrawals,
        ).allBlockingWithdrawn) return decideHammerAdjudicated();
        return decide('failure', 'Blocking adversarial review is still unsettled.', 'blocking-review');
      }
    }
    // If neither the primary nor the fallback has settled, the gate stays blocked.
    return decide('pending', 'Adversarial review (primary quota-capped) is awaiting fallback verdict.', 'awaiting-fallback');
  }

  if (primaryRowIsStale && (publicHygieneHeld || effectiveReviewedHead !== reviewedHead)) {
    // REBASETRAILER-01: the classifier that suppressed the review refresh for
    // this head also tells the gate. Under MSM a closer-produced head is the
    // closer's to validate and needs no re-review, so the gate does not claim
    // one is pending. It stays pending: only the closer's merge settles it.
    if (hammerHeadOwnership(closerProducedHead, headSha)) {
      return decide(
        'pending',
        'The closer produced this head and validates it; no re-review of the current head is pending.',
        'closer-produced-head'
      );
    }
    return decide(
      'pending',
      'Live head has advanced past the reviewed head; re-review of the current head is pending.',
      'stale-review-head'
    );
  }

  if (publicHygieneHeld) {
    return decide('pending',
      'Completed review held by public hygiene. Inspect the private recovery evidence.',
      PUBLIC_HYGIENE_HOLD_FAILURE_CLASS);
  }

  if (reviewStatus === 'failed') {
    // Infrastructure failures (reviewer crashed before posting any verdict)
    // intentionally post `success` so the GitHub status check does NOT block
    // a mobile merge. A red gate that exists because our own pipeline broke
    // is operator-hostile — there's no real adversarial finding here, only a
    // missing one. The description carries the failure class so the operator
    // can read it on the PR; if they want to merge anyway it doesn't take
    // admin override. Real adversarial findings (`blocking-review` below)
    // still post `failure`.
    const decisionSuffix = reviewRow?.operator_decision_id
      ? ` — operator decision ${reviewRow.operator_decision_id}` : '';
    const failureClass = reviewerFailureClass(reviewRow);
    if (failureClass === 'reviewer-timeout') {
      return decide('success', `Adversarial reviewer timed out before posting; operator decides.${decisionSuffix}`, 'reviewer-timeout');
    }
    if (failureClass === 'launchctl-bootstrap') {
      return decide('success', `Claude reviewer bootstrap failed before posting; operator decides.${decisionSuffix}`, 'reviewer-launchctl-bootstrap');
    }
    if (failureClass === 'cascade') {
      return decide('success', `Adversarial reviewer hit an upstream cascade before posting; operator decides.${decisionSuffix}`, 'reviewer-cascade');
    }
    return decide('success', `Adversarial review failed before posting; operator decides.${decisionSuffix}`, 'review-failed');
  }
  if (reviewStatus === 'failed-orphan') {
    return decide('success', 'Adversarial review needs operator verification (orphaned reviewer).', 'review-failed-orphan');
  }
  if (reviewStatus !== 'posted') {
    return decide(
      'failure',
      `Unexpected adversarial review state: ${reviewStatus || 'missing'}.`,
      'review-state-unknown'
    );
  }

  // Registered waivers page alongside ordinary remediation.
  if (labelFindings) {
    const realStop = ['stopped', 'failed'].includes(latestJobStatus)
      && !latestJob?.remediationPlan?.stop?.code?.startsWith('operator-label-required:');
    if (labelFindings.allGated && !hasActiveSamePrRemediation && !realStop) {
      return decide('failure', 'Review requires an operator waiver label and a fresh review.',
        operatorLabelGates[0].reason, { operatorDecisionRequired: true });
    }
  }

  if (!latestJob) {
    // ADVISORYSETTLE-04: the row stores no body, so a first pass with no follow-up job settles from the
    // captured pass on the reviewed head, the source `resolveSettledReviewVerdict` already settles from.
    const rowBody = extractReviewBodyFromRow(reviewRow);
    const reviewed = String(effectiveReviewedHead ?? '').trim();
    const captureMatches = reviewed && String(capturedReview?.headSha ?? '').trim() === reviewed;
    // A live lookup answers for the current head. A proven cross-head carry
    // still uses its own reviewed head and adjudication evidence.
    let reviewBody = typeof rowBody === 'string' && rowBody.trim() ? rowBody : captureMatches ? capturedReview?.body : null;
    if (liveHeadReview !== undefined && reviewed && reviewed === headSha) {
      const live = liveReviewVerdict(liveHeadReview);
      if (!live || live.verdict) reviewBody = live?.body;
    }
    if (typeof reviewBody === 'string' && reviewBody.trim()) {
      const normalizedVerdict = normalizeEffectiveReviewVerdict(reviewBody);
      if (normalizedVerdict === 'comment-only' || normalizedVerdict === 'approved') {
        return decide('success', 'Non-blocking adversarial review is settled.', 'review-settled');
      }
      if (normalizedVerdict === 'request-changes') {
        if (hammerAdjudicated(reviewBody)) return decideHammerAdjudicated();
        return decide('failure', 'Blocking adversarial review is still unsettled.', 'blocking-review');
      }
    }
    return decide('pending', 'Posted review is waiting for follow-up ledger reconciliation.', 'awaiting-ledger');
  }

  if (latestJob?.remediationPlan?.stop?.code === 'committed-unpublished') {
    const commit = latestJob.unpublishedWork?.commitSha || 'unknown';
    if (headSha && commit === headSha) {
      return decide('pending', `Remediation job ${latestJob.jobId} commit is published; re-review of the current head is pending.`,
        'remediation-published-awaiting-review');
    }
    return decide('failure', `Remediation job ${latestJob.jobId} committed ${commit} locally; publication is pending.`,
      'remediation-committed-unpublished');
  }
  if (latestJobStatus === 'pending') {
    if (isSettledReviewJob(latestJob)) {
      return decide('success', 'Non-blocking adversarial review is settled.', 'review-settled');
    }
    if (latestJob.branchResolution?.state === 'blocked') {
      return decide('pending', 'Remediation is blocked while resolving the PR head branch; resolution will retry.', 'branch-unresolved');
    }
    return decide('pending', 'Remediation is queued.', 'remediation-queued');
  }
  if (latestJobStatus === 'in-progress') {
    return decide('pending', 'Remediation is in progress.', 'remediation-in-progress');
  }
  if (liveReReview && !liveReReview.verdict) {
    return decide('pending', 'Waiting for a verified live re-review verdict.', 'awaiting-ledger');
  }
  const normalizedVerdict = liveReReview?.verdict
    ?? normalizeEffectiveReviewVerdict(postedRowAnswersRequest ? postedReReviewBody : latestJob.reviewBody);
  if (normalizedVerdict === 'comment-only' || normalizedVerdict === 'approved') {
    return decide('success', 'Non-blocking adversarial review is settled.', 'review-settled');
  }
  // HAMFINAL-01: checked before the failed/stopped branches so a review the
  // hammer fully adjudicated is never reported as "operator decision required".
  if (
    normalizedVerdict === 'request-changes'
    && !(latestJobStatus === 'completed' && latestJob?.reReview?.requested === true)
    && hammerAdjudicated(latestJob.reviewBody)
  ) {
    return decideHammerAdjudicated();
  }
  if (latestJobStatus === 'failed') {
    // Pipeline gave up (remediation worker died / infra issue) — don't block
    // operator's merge button. Real adversarial findings still surface in
    // the PR review comment thread; the operator decides without needing
    // admin override on mobile. See note in the `failed` branch above.
    return decide(
      'success',
      `Remediation FAILED with findings unresolved (${describeUnsettledVerdict(normalizedVerdict)}) — NOT a clean review; operator decision required (see review thread).`,
      'remediation-failed',
      { operatorDecisionRequired: true }
    );
  }
  if (latestJobStatus === 'stopped') {
    // Stops can leave the last verdict at Request-changes,
    // but at this point the operator has full context (the review thread)
    // and `request-changes` below still posts `failure` for the "verdict is
    // really request-changes after a settled remediation" case. The
    // `stopped` state itself is a pipeline-give-up signal, not an
    // adversarial signal — don't block the merge button on infra giving up.
    return decide(
      'success',
      `Remediation STOPPED with findings unresolved (${describeUnsettledVerdict(normalizedVerdict)}) — NOT a clean review; operator decision required (see review thread).`,
      'remediation-stopped',
      { operatorDecisionRequired: true }
    );
  }
  if (latestJobStatus === 'completed' && latestJob?.reReview?.requested === true && !reReviewFulfilled) {
    return decide('pending', 'Queued re-review has not posted yet.', 'rereview-queued');
  }

  if (normalizedVerdict === 'request-changes') {
    return decide('failure', 'Blocking adversarial review is still unsettled.', 'blocking-review');
  }
  if (normalizedVerdict === null) {
    return decide('failure', 'Posted review is missing a verdict in the ledger.', 'missing-verdict');
  }
  return decide('failure', 'Posted review verdict is malformed.', 'unknown-verdict');
}

async function readReviewRowForGate(rootDir, { repo, prNumber }) {
  const db = openReviewStateDb(rootDir);
  try {
    ensureReviewStateSchema(db);
    return getReviewRow(db, { repo, prNumber });
  } finally {
    db.close();
  }
}

async function buildAdversarialGateSnapshot(rootDir, {
  repo,
  prNumber,
  headSha,
  mergeability = null,
  labels = [],
  prUpdatedAt = null,
  prAuthor = null,
  reviewRow = null,
  includeSettledReview = false,
  liveHeadReview = undefined,
  // COMMENTCLOSE-01: recorded final-round pushes; only the AMA closer passes them.
  commentOnlyFinalRoundPushes = null,
  execFileImpl = execFileAsync,
  fetchLatestLabelEventImpl,
  operatorApprovalEvent = undefined,
  hammerWithdrawals: hammerWithdrawalsOverride = undefined,
  reviewCurrencyCwd = undefined,
} = {}) {
  const resolvedRow = reviewRow || await readReviewRowForGate(rootDir, { repo, prNumber });
  const latestJob = findLatestFollowUpJobForPR(rootDir, { repo, prNumber });
  // Branch ownership is PR-scoped, even when a parked row or a head move has
  // made review evidence unsettled. Operator retriggers can queue a worker
  // without resetting ci-blocked; neither row status nor job recency waives it.
  const activeFollowUpJob = findActiveRemediationJob(rootDir, { repo, prNumber });
  const hasActiveSamePrRemediation = activeFollowUpJob !== null;
  // ASR-06. Resolved for EVERY gated head, not only for rows Argus owns,
  // because a `high` finding blocks a routable PR too: a human PR that touches a
  // dependency manifest gets its normal adversarial review AND an Argus review,
  // and the normal review going clean must not merge over an install-script
  // finding the normal review was never looking for.
  const argusVerdict = headSha
    ? resolveArgusSecurityVerdict({ rootDir, repo, prNumber, headSha })
    : null;
  const shouldIncludeSettledReview = includeSettledReview === true
    || (includeSettledReview === 'quota-capped' && primaryReviewerQuotaCappedForRow(resolvedRow));
  let settledReview = shouldIncludeSettledReview
    ? resolveSettledReviewVerdict(rootDir, {
      repo,
      prNumber,
      reviewRow: resolvedRow,
      currentHeadSha: headSha,
      liveHeadReview,
      commentOnlyFinalRoundPushes,
    })
    : null;
  if (settledReview && hasActiveSamePrRemediation) {
    Object.assign(settledReview, { verdict: '', remediationPending: true, ...UNKNOWN_BLOCKERS });
  }
  let reviewedHeadSha = resolveProvenReviewedHead(settledReview);
  // HAMFINAL-01: the hammer's final `withdrawn-by-hammer` adjudications.
  let hammerWithdrawals = hammerWithdrawalsOverride ?? readHammerWithdrawals({ rootDir, repo, prNumber });
  let reviewCurrency = null;
  if (reviewedHeadSha && headSha && hammerWithdrawals.some(entry => entry.headSha !== headSha)) {
    const get = async path => JSON.parse((await meteredExecFile(execFileImpl, 'gh', ['api', path],
      { timeout: 15000, maxBuffer: 16 * 1024 * 1024 })).stdout);
    const currency = createReviewCurrencyReader({ repo, prNumber, rootDir, get, cwd: reviewCurrencyCwd });
    reviewCurrency = await currency(reviewedHeadSha, headSha);
    try {
      const reviews = await get(`repos/${repo}/pulls/${prNumber}/reviews?per_page=100`);
      const logins = amaAuthoritativeReviewerLoginsForModel(resolvedRow?.reviewer);
      const review = Array.isArray(reviews) && reviews.length < 100 ? reviews.findLast(entry =>
        entry.commit_id === reviewedHeadSha && logins.includes(String(entry.user?.login || '').replace(/\[bot\]$/, ''))) : null;
      if (!review || !await isCurrentAuthoritativeFamilyReview(review, reviews, headSha,
        (from, to) => get(`repos/${repo}/compare/${from}...${to}`), currency)) {
        reviewCurrency = { reviewedHead: reviewedHeadSha, currentHead: headSha, current: false,
          missingProof: reviewCurrency.missingProof || `latest authoritative review missing or superseded for ${reviewedHeadSha} -> ${headSha}` };
        hammerWithdrawals = [];
      } else {
        reviewCurrency = await currency(reviewedHeadSha, headSha, { review });
        if (reviewCurrency.current && shouldIncludeSettledReview && !hasActiveSamePrRemediation) {
          const verdict = normalizeEffectiveReviewVerdict(review.body);
          settledReview = { verdict, remediationPending: false, reviewedHeadSha,
            evidenceVersion: createHash('sha256').update(String(review.body || '')).digest('hex'),
            ...classifyBlockersFromBody(review.body, verdict) };
        }
        const comments = await get(`repos/${repo}/issues/${prNumber}/comments?per_page=100`);
        if (!Array.isArray(comments) || comments.length >= 100) throw new Error('missing or capped withdrawal comments');
        hammerWithdrawals = await carryHammerWithdrawals(hammerWithdrawalsFromComments(comments, hammerWithdrawals), headSha, currency);
      }
    } catch {
      // No live comment verification means no cross-head withdrawal evidence.
      hammerWithdrawals = [];
      reviewCurrency = { reviewedHead: reviewedHeadSha, currentHead: headSha, current: false,
        missingProof: `live authoritative review or withdrawal comment provenance unreadable for ${reviewedHeadSha} -> ${headSha}` };
    }
  }

  let operatorApproval = null;
  const hasOperatorApprovedLabel = normalizeLabelNames(labels).includes(OPERATOR_APPROVED_LABEL);
  if (hasOperatorApprovedLabel && headSha) {
    const event = operatorApprovalEvent === undefined && typeof fetchLatestLabelEventImpl === 'function'
      ? await fetchLatestLabelEventImpl(repo, prNumber, OPERATOR_APPROVED_LABEL, {
        execFileImpl,
      })
      : operatorApprovalEvent;
    operatorApproval = buildScopedOperatorApproval(
      {
        headSha,
        prUpdatedAt,
        prAuthor,
        operatorApprovalEvent: event,
      },
      latestJob
    );
  }

  const failureDecision = readReviewFailureDecision(rootDir, repo, prNumber, headSha);
  const decisionUpdatedMs = parseTimestampMs(failureDecision?.updatedAt);
  const latestFailureMs = parseTimestampMs(resolvedRow?.failed_at);
  const operatorDecisionId = decisionUpdatedMs !== null && latestFailureMs !== null
    && decisionUpdatedMs >= latestFailureMs ? failureDecision?.id : undefined;

  // REVIEWCARRY-01: the recorded generated-only carry-forward for this exact pair.
  const rowReviewedHead = reviewRowReviewerHeadSha(resolvedRow);
  const reviewCarryForward = headSha && rowReviewedHead && rowReviewedHead !== headSha
    ? readReviewCarryForwardRecord(rootDir, { repo, prNumber, reviewedHead: rowReviewedHead, currentHead: headSha })
    : null;
  const effectiveReviewedHead = effectiveGateReviewedHead(rowReviewedHead, headSha, reviewCarryForward, reviewCurrency);
  // The row stores no body. Its posting timestamp and the capture's timestamp
  // must both follow the request, since a prior pass can share the same head.
  let postedReReview = null;
  // Preserve the exact reviewed-head capture even when the caller resolves
  // currency after this snapshot. The decision still checks the effective head.
  if (postedRowAnswersReReview(latestJob, resolvedRow, rowReviewedHead)) {
    const pass = findCapturedReviewerPassForHead(rootDir, { repo, prNumber, headSha: rowReviewedHead });
    const capturedMs = parseTimestampMs(pass?.body_captured_at);
    if (capturedMs !== null && capturedMs > reReviewRequestedMs(latestJob)) {
      postedReReview = { body: pass.body_md, headSha: pass.head_sha };
    }
  }
  // ADVISORYSETTLE-02/03/04: the gate settled on this re-review, so the settled-review head is the
  // capture's own head, never the job body or the resolver's fallback head. Without a live review the
  // verdict and blockers come from the capture too. With one, they stay the live body's (the fail-open
  // guard's purpose) and the head is replaced only when that live body is the capture's own body, up to
  // GitHub's CRLF line-ending rewrite: an unresolved lookup, a missing verdict, or any other live body (a
  // newer review, an edit) leaves the live-derived evidence. The findings capture does not read an
  // identity from here (ADVISORYSETTLE-04): it resolves the captured pass on this head from the verified
  // `reviewBody` after the gate. `evidenceVersion` stays the digest of the body the verdict came from,
  // which the hammer-stop inputs use to see a same-head review edit. A cross-head live reconcile
  // (`reviewCurrency`) stays authoritative.
  if (settledReview && postedReReview && postedReReview.headSha === effectiveReviewedHead
    && !hasActiveSamePrRemediation && reviewCurrency === null) {
    const live = liveHeadReview === undefined ? null : liveReviewVerdict(liveHeadReview);
    const lineEndings = text => String(text ?? '').replace(/\r\n/g, '\n');
    if (liveHeadReview === undefined || (live?.verdict && lineEndings(live.body) === lineEndings(postedReReview.body))) {
      const body = live ? live.body : postedReReview.body;
      const verdict = live ? live.verdict : String(normalizeEffectiveReviewVerdict(body) || '').toLowerCase();
      settledReview = { ...(live ? settledReview : {}), verdict, remediationPending: false,
        reviewedHeadSha: postedReReview.headSha,
        evidenceVersion: createHash('sha256').update(String(body || '')).digest('hex'),
        ...classifyBlockersFromBody(body, verdict) };
      reviewedHeadSha = resolveProvenReviewedHead(settledReview);
    }
  }
  let capturedReview = null;
  const liveLookupCoversReviewedHead = liveHeadReview !== undefined && effectiveReviewedHead === headSha;
  const canUseStoredFirstPass = !liveLookupCoversReviewedHead || liveReviewVerdict(liveHeadReview)?.verdict === '';
  if (canUseStoredFirstPass && !latestJob && !String(extractReviewBodyFromRow(resolvedRow) ?? '').trim()
    && reviewRowStatus(resolvedRow) === 'posted') {
    const pass = findCapturedReviewerPassForHead(rootDir, { repo, prNumber, headSha: effectiveReviewedHead });
    if (pass) capturedReview = { body: pass.body_md, headSha: pass.head_sha };
  }
  return {
    reviewRow: resolvedRow ? { ...resolvedRow, operator_decision_id: operatorDecisionId } : resolvedRow,
    latestJob,
    postedReReview,
    capturedReview,
    liveHeadReview,
    reviewCarryForward,
    hasActiveSamePrRemediation,
    activeFollowUpJob,
    operatorApproval,
    labels,
    headSha,
    settledReview,
    reviewedHeadSha,
    reviewCurrency,
    argusVerdict,
    hammerWithdrawals,
    mergeableState: shouldIncludeSettledReview ? normalizeGithubMergeability(mergeability || {}) : '',
  };
}

async function publishAdversarialGateStatus(rootDir, {
  repo,
  prNumber,
  headSha,
  decision,
  execFileImpl = execFileAsync,
  env = process.env,
  mkdirImpl = mkdirSync,
  readRecordImpl = readFileSync,
  writeRecordImpl = writeFileAtomic,
} = {}) {
  if (!repo || !headSha || !decision?.state) {
    return { posted: false, reason: 'missing-input' };
  }
  const normalizedPrNumber = normalizePrNumber(prNumber);
  const context = decision.context || resolveGateStatusContext(env);

  // Operator kill-switch for the adversarial-gate status check.
  // Set ADVERSARIAL_GATE_STATUS_DISABLED=true in the watcher's
  // launchd plist (or the operator's local env) to skip the
  // `gh api POST /statuses` call. The watcher's other behavior
  // (reviews, remediation, audit) is unaffected; only the GitHub
  // status-check posting is suppressed. To re-enable, unset the
  // env var and bounce the watcher.
  const disabledByConfig = String(env.ADVERSARIAL_GATE_STATUS_DISABLED ?? '')
    .trim()
    .toLowerCase() === 'true';
  if (disabledByConfig) {
    return {
      posted: false,
      reason: 'disabled-by-config',
      record: { context, repo, prNumber: normalizedPrNumber, headSha, state: decision.state },
    };
  }

  const existingRecord = readGateRecord(
    rootDir,
    { repo, prNumber: normalizedPrNumber, headSha },
    readRecordImpl
  );
  if (matchesPublishedDecision(existingRecord, { ...decision, context })) {
    return { posted: false, reason: 'unchanged', record: existingRecord };
  }

  const token = env.GITHUB_TOKEN;
  if (!token) {
    throw new Error('GITHUB_TOKEN is required to publish adversarial gate status');
  }

  const [owner, repoName] = String(repo).split('/');
  if (!owner || !repoName) {
    throw new Error(`Invalid repo slug: ${repo}`);
  }

  const allowlistedEnv = {
    PATH: env.PATH ?? '/usr/bin:/bin',
    HOME: env.HOME ?? '',
    GH_TOKEN: token,
  };
  if (env.GHA_ADAPTER_BIN) allowlistedEnv.GHA_ADAPTER_BIN = env.GHA_ADAPTER_BIN;
  if (env.AGENT_OS_GITHUB_ADAPTER_BIN) {
    allowlistedEnv.AGENT_OS_GITHUB_ADAPTER_BIN = env.AGENT_OS_GITHUB_ADAPTER_BIN;
  }

  let adapterHandled = false;
  try {
    const adapterResult = await writeAdapterCommitStatus(
      repo,
      headSha,
      {
        state: decision.state,
        context,
        description: decision.description,
      },
      { execFileImpl, env: allowlistedEnv, rootDir }
    );
    adapterHandled = adapterResult?.ran === true;
  } catch (adapterErr) {
    if (!adapterUnsupportedError(adapterErr)) {
      throw adapterErr;
    }
  }
  if (!adapterHandled) {
    await meteredExecFile(execFileImpl,
      'gh',
      [
        'api',
        '--method',
        'POST',
        `repos/${owner}/${repoName}/statuses/${headSha}`,
        '-f',
        `state=${decision.state}`,
        '-f',
        `context=${context}`,
        '-f',
        `description=${decision.description}`,
      ],
      {
        env: allowlistedEnv,
        maxBuffer: 2 * 1024 * 1024,
      }
    );
  }

  mkdirImpl(gateRecordDir(rootDir), { recursive: true });
  const record = {
    context,
    repo,
    prNumber: normalizedPrNumber,
    headSha,
    state: decision.state,
    description: decision.description,
    reason: decision.reason,
    postedAt: new Date().toISOString(),
    // Keep the head's review handoff after queued/running status replaces it.
    ...((existingRecord?.docsFastPathWithdrawn === true
      || (existingRecord?.state === 'pending' && existingRecord.reason === DOCS_WITHDRAWAL_REASON)
      || (decision.state === 'pending' && decision.reason === DOCS_WITHDRAWAL_REASON))
      ? { docsFastPathWithdrawn: true } : {}),
  };
  writeRecordImpl(
    gateRecordPath(rootDir, { repo, prNumber, headSha }),
    `${JSON.stringify(record, null, 2)}\n`,
    { mode: 0o640 }
  );
  pruneGateRecordsForPR(rootDir, { repo, prNumber, keepHeadSha: headSha });
  return { posted: true, record };
}

async function projectAdversarialGateStatus(rootDir, {
  repo,
  prNumber,
  headSha,
  labels = [],
  prUpdatedAt = null,
  prAuthor = null,
  reviewRow = null,
  execFileImpl = execFileAsync,
  fetchLatestLabelEventImpl,
  operatorApprovalEvent = undefined,
  env = process.env,
  gateProvider = null,
  reviewCurrencyCwd = undefined,
  domainId = 'code-pr',
  now = () => new Date(),
  closerProducedHead = null,
} = {}) {
  const snapshot = await buildAdversarialGateSnapshot(rootDir, {
    repo,
    prNumber,
    headSha,
    labels,
    prUpdatedAt,
    prAuthor,
    reviewRow,
    includeSettledReview: 'quota-capped',
    reviewCurrencyCwd,
    execFileImpl,
    fetchLatestLabelEventImpl,
    operatorApprovalEvent,
  });
  const decision = pickAdversarialGateStatus({ ...snapshot, env, closerProducedHead });
  if (decision.reason === 'review-queued' && (reviewRow?.reviewer ?? '') === '' && reviewRow?.revision_ref === headSha) {
    // A drained watcher can project the unrouted row before assigning a reviewer.
    // Keep the withdrawal receipt so the next poll stays on the review path.
    const prior = readGateRecord(rootDir, { repo, prNumber, headSha });
    if (prior?.state === 'pending' && prior.reason === DOCS_WITHDRAWAL_REASON) {
      decision.reason = prior.reason;
      decision.description = prior.description ?? decision.description;
    }
  }
  const durableDecision = durableGateDecision(decision, {
    repo,
    prNumber,
    headSha,
    env,
    now,
  });
  const provider = gateProvider ?? {
    providerId: 'github-commit-status',
    gate: async (subject, revisionRef, durableDecision) => {
      const publish = await publishAdversarialGateStatus(rootDir, {
        repo: subject.repo,
        prNumber: subject.prNumber,
        headSha: revisionRef,
        decision: durableDecision,
        execFileImpl,
        env,
      });
      return {
        gated: publish.posted === true || publish.reason === 'unchanged',
        providerId: 'github-commit-status',
        revisionRef,
        publish,
      };
    },
  };
  const gate = await provider.gate({ domainId, repo, prNumber }, headSha, durableDecision);
  const publish = gate.publish ?? gate;
  return { decision: durableDecision, publish, snapshot };
}

export {
  buildAdversarialGateSnapshot,
  deleteGateRecordsForPR,
  pickAdversarialGateStatus,
  projectAdversarialGateStatus,
  pruneGateRecordsForPR,
  readGateRecord,
  publishAdversarialGateStatus,
  resolveProvenReviewedHead,
  resolveSettledReviewVerdict,
};
