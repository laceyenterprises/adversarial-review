import { externalContributionBlockReason } from '../watcher-title-guardrails.mjs';
import { TRANSIENT_GATE_READ_REASONS } from './daemon-decline.mjs';
import { setTimeout as sleepTimer } from 'node:timers/promises';
import { isMergeDisabledForRepository, MERGE_DISABLED_FOR_REPOSITORY } from '../merge-disabled-repositories.mjs';
import { isGitHubRateLimitError, rateLimitErrorObservation } from '../rate-limit-throttle.mjs';
import { observeClosureLag } from './closure-lag.mjs';
import { attestationRecordErrorDetails } from '../attestation-record-error.mjs';
import { loadAwareTimeoutMs } from '../load-aware-timeout.mjs';
import { buildMergeCommitBody } from './closing-keywords.mjs';
import { publicCoauthorIdentities } from '../public-git-identity.mjs';
import { readLivePullRequestIdentity } from '../github-pr-identity.mjs';
import { reconcileHammerWriterHold, writerHoldDrainElapsed, writerHoldOpenUnchanged, HAMMER_WRITER_HOLD, hammerWriterHoldIdentity, hammerWriterInputsChanged, observeHammerWriterHold,
  pageHammerWriterHold, readHammerWriterHold } from './hammer-writer-hold.mjs';
import { inspectMergeLease, readMergeLeaseHolders } from './merge-lease.mjs';
import { requiresNonBlockingRemediation } from './effective-policy.mjs';
import { classifyCheckRollup } from '../checks-summary.mjs';
import { hasUnreservedMissingRequiredContexts, startMissingRequiredWorkflows } from '../ci-recovery.mjs';

/**
 * MSM-03 — daemon clean-path merge ("Path B").
 *
 * Operator intent (agent-os #3123): *"Hammer will almost always be needed
 * because the final review will almost always carry findings. In a world where
 * it's completely clean, the daemon clicks the button; otherwise it's hammer all
 * the way."* A fully-clean, green, mergeable settled PR does not need a
 * remediation agent — clicking merge is a deterministic GitHub API call, so the
 * watcher daemon performs it inline. Anything with a finding routes to the
 * hammer (MSM-04); this module never spawns an agent.
 *
 * Hard invariants (mirrors the module doc of `merge-eligibility.mjs`):
 *
 *   - **No local CI.** The daemon has no local environment and must NEVER run a
 *     local test battery — that was the original merge-agent state machine's
 *     fatal flaw. The daemon trusts GitHub's required checks + `mergeable` for
 *     the zero-findings case. Both the daemon and the hammer now trust GitHub's
 *     required checks as the sole CI authority (MSM-01); the hammer additionally
 *     remediates findings and rebases before merge, but it too runs no local
 *     test battery. This module reads GitHub state and calls `gh pr merge`; it
 *     has no local-CI seam and injects none.
 *   - **Clean-only by default (STRICT).** With strict mode on, the daemon is
 *     never allowed to merge a PR that carries ANY finding — blocking OR
 *     non-blocking — in the final review. Any finding (or an unknown finding
 *     classification) declines the daemon path so the caller routes to the
 *     hammer. When strict mode is explicitly off, the daemon may merge over
 *     known non-blocking findings only; blocking or unknown finding state still
 *     declines.
 *   - **Eligibility is the shared MSM-02 predicate.** The daemon reuses
 *     `evaluateMergeEligibility` so the hammer and daemon cannot drift apart on
 *     "may this PR merge right now?".
 *
 * The daemon retries transient `gh`/GitHub failures (transport
 * reset, TLS handshake timeout, DNS/socket timeout, OS-level spawn/resource
 * errors, HTTP 5xx, rate-limit / secondary-rate-limit) retry with bounded
 * exponential backoff + jitter under the same lease, and the live head is
 * re-read before every attempt. A fresh read with no candidate head is treated
 * like a transient gate-read failure; the daemon never substitutes the earlier
 * validated head for that missing live data. Non-transient failures (head
 * mismatch, merge rejection, permission/auth failure, branch-protection/ruleset
 * failure, already-merged/closed, unmergeable state, required-check failure)
 * fail closed immediately with no retry. Exhausted retries write a non-merged
 * `daemon-merge` audit and release the lease. No path here spawns a hammer.
 *
 * @module ama/daemon-merge
 */

import { isExecutedMergeRefusal, recordMergeActionBestEffort } from './merge-action-receipt.mjs';
import {
  appendAmaAuditAttempt,
  readAmaAuditEntry,
  writeAmaAuditEntry,
} from './audit.mjs';
import { evaluateMergeEligibility } from './merge-eligibility.mjs';
import { rollupFailures } from '../ci-infrastructure.mjs';
import { isTransientGhError } from '../gh-cli.mjs';
import { hasOperatorApprovedOverride } from './eligibility.mjs';
import { evaluateMergeCapabilityEnforcement } from './merge-capability-enforcement.mjs';
import {
  findMalformedProtectivePredecessorLines,
  isProtectorOpen,
  protectivePredecessorMergeWindowFinding,
  resolveProtectivePredecessorDeclaration,
} from './protective-predecessor.mjs';

/** Bounded-retry defaults for the daemon path. */
export const DAEMON_MERGE_DEFAULTS = Object.freeze({
  // Independent daemon merge retry budget. Hammer dispatch lifetime ceilings
  // must not change clean-path merge retries.
  retryCap: 2,
  // HAM_MERGE_BACKOFF_BASE_SECONDS default, in ms.
  backoffBaseMs: 2000,
  // Hammer jitter is `int(rand()*3)` seconds → 0/1/2 s.
  jitterSteps: 3,
});

export const DAEMON_MERGE_SUBPROCESS_TIMEOUT_MS = 30_000;

const DAEMON_MERGE_DIAGNOSTIC_MAX_CHARS = 4_000;
const DOCS_RECORD_MAX_FAILURES = 3;
const DOCS_RECORD_BACKOFF_BASE_MS = 60_000;

/**
 * Marker recorded on every daemon-written audit doc + attempt so the audit is
 * distinguishable from the hammer's (`Closed-By: hammer`) audit for the same
 * `(repo, pr, head)` tuple.
 */
export const DAEMON_MERGE_CLOSURE_AUTHORITY = 'daemon-merge';

/**
 * Terminal `failed-without-merge` reasons that are PERMANENT for this validated
 * head — a subsequent tick must not re-take the daemon path and re-loop. A
 * transient budget exhaustion (`merge-retry-budget-exhausted`) is NOT in this
 * set: the next tick may re-attempt with a fresh lease.
 */
const PERMANENT_TERMINAL_REASONS = Object.freeze([
  'stale-head',
  'gate-not-eligible',
  'permanent-merge-rejection',
  'unclassified-merge-failure',
]);

function docsGateRefusal(gate, reasons) {
  const checksBlocked = reasons.includes('ci-not-green');
  const checksFailed = checksBlocked && rollupFailures(gate.requiredChecks).length > 0;
  return {
    reviewRequired: checksFailed || reasons.includes('pr-not-mergeable'),
    checksUnsettled: checksBlocked && !checksFailed,
  };
}

/**
 * Disposition vocabulary returned to the watcher.
 *
 *   - `merged`       — the daemon merged; a `succeeded` audit was written and
 *                      the lease released. Caller skips closer + merge-agent.
 *   - `failed-closed`— the daemon took the path but failed closed (permanent
 *                      rejection or exhausted transient budget); a non-merged
 *                      audit was written and the lease released. Caller skips —
 *                      NO hammer is spawned from this path.
 *   - `deferred`     — the daemon did not take authority this tick (lease held
 *                      by another principal, or audit bootstrap failed). Caller
 *                      skips this tick and retries next tick. No double-merge.
 *   - `not-taken`    — the daemon declined (findings present/unknown, ineligible
 *                      GitHub state, or a prior permanent terminal failure on
 *                      this head). Caller falls through to the existing closer /
 *                      hammer dispatch path.
 */
export const DAEMON_MERGE_DISPOSITION = Object.freeze({
  MERGED: 'merged',
  FAILED_CLOSED: 'failed-closed',
  DEFERRED: 'deferred',
  NOT_TAKEN: 'not-taken',
});

export const DAEMON_LEASE_CONTENTION_RETRY_DELAYS_MS = [250, 500];

/**
 * Is this settled review FULLY CLEAN — zero blocking AND zero non-blocking
 * findings, both classifications KNOWN? Fails closed on any unknown finding
 * state (a review whose finding classification is unavailable is NOT clean).
 *
 * @param {object} [reviewState]
 * @param {number=} reviewState.blockingFindingCount
 * @param {string=} reviewState.blockingFindingState     'known' | 'unknown'
 * @param {number=} reviewState.nonBlockingFindingCount
 * @param {string=} reviewState.nonBlockingFindingState  'known' | 'unknown'
 * @returns {boolean}
 */
export function isFullyCleanSettledReview(reviewState = {}) {
  return isDaemonMergeReviewAllowed(reviewState, { strictNonBlockingRemediation: true });
}

export function sameFullReviewHead(left, right) {
  return typeof left === 'string' && typeof right === 'string'
    && /^[0-9a-f]{40}$/i.test(left) && left.toLowerCase() === right.toLowerCase();
}

export function isDaemonMergeReviewAllowed(reviewState = {}, policy) {
  return resolveDaemonMergeUncleanReason(reviewState, policy) === null;
}

/**
 * The precise reason a review is NOT daemon-clean, for surfacing to the caller.
 * `null` when the review IS fully clean.
 */
export function resolveDaemonMergeUncleanReason(reviewState = {}, policy) {
  const blockingState = String(reviewState?.blockingFindingState || '').trim().toLowerCase();
  const nonBlockingState = String(reviewState?.nonBlockingFindingState || '').trim().toLowerCase();
  if (blockingState !== 'known' || nonBlockingState !== 'known') return 'findings-unknown';
  const blockingCount = normalizeFindingCount(reviewState.blockingFindingCount);
  const nonBlockingCount = normalizeFindingCount(reviewState.nonBlockingFindingCount);
  if (blockingCount === null || nonBlockingCount === null) return 'findings-unknown';
  if (blockingCount !== 0) return 'blocking-findings-present';
  if (requiresNonBlockingRemediation(policy) && nonBlockingCount !== 0) return 'non-blocking-findings-present';
  return null;
}

function normalizeFindingCount(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

const MERGE_COMMAND_ECHO = /^Command failed: (?:[^\r\n]*\/)?gh pr merge(?:\s|$)/;

function mergeErrorText(value) {
  const text = String(value ?? '');
  return MERGE_COMMAND_ECHO.test(text) ? '' : text;
}

export async function execDaemonMergeCommand(execFileImpl, file, args, ...options) {
  try {
    return await execFileImpl(file, args, ...options);
  } catch (error) {
    if (!MERGE_COMMAND_ECHO.test(error?.message ?? '')) throw error;
    // Node joins the arguments verbatim, including newlines in --body.
    const echo = `Command failed: ${file} ${args.join(' ')}\n`;
    const message = error.message.startsWith(echo)
      ? error.message.slice(echo.length) : mergeErrorText(error.stderr);
    throw Object.create(Object.getPrototypeOf(error), {
      ...Object.getOwnPropertyDescriptors(error),
      message: { value: message, writable: true, configurable: true },
    });
  }
}

export function isSilentDaemonMergeInterruption(error) {
  return Boolean((error?.killed || error?.signal) &&
    !mergeErrorText(error.stderr).trim() && !mergeErrorText(error.stdout).trim()
    && !mergeErrorText(error.message).trim());
}

export function isDaemonMergeAbort(error) {
  return error?.aborted === true || error?.name === 'AbortError'
    || (error?.exitCode ?? error?.code) === 'ABORT_ERR'
    || [typeof error === 'string' ? error : error?.message, error?.stderr, error?.stdout]
      .some(value => /\bTh(?:e|is) operation was aborted\b/i.test(mergeErrorText(value)));
}

export function daemonMergeFailure(error) {
  const stderr = mergeErrorText(error?.stderr);
  return {
    exitCode: error?.code ?? null,
    signal: error?.signal ?? null,
    killed: error?.killed === true,
    ...(isDaemonMergeAbort(error) ? { aborted: true } : {}),
    stderr: stderr.trim() ? stderr : mergeErrorText(error?.message),
    stdout: mergeErrorText(error?.stdout),
    githubRateLimitKind: error?.githubRateLimitKind || rateLimitErrorObservation({ ...error, stderr })?.kind,
    budgetDeferred: error?.budgetDeferred === true,
  };
}

/**
 * Classify a `gh pr merge` (or live-gate read) failure, mirroring the MSM-01
 * hammer classifier order EXACTLY: already-merged wins first, then permanent,
 * then retryable; anything unmatched is `unclassified` (fail closed, no retry).
 *
 * @param {string|object} text  Command output or structured failure.
 * @returns {'already-merged'|'permanent'|'retryable'|'unclassified'}
 */
export function classifyDaemonMergeError(text) {
  const stderr = mergeErrorText(typeof text === 'string' ? text : text?.stderr);
  const haystack = [stderr, mergeErrorText(text?.stdout), mergeErrorText(text?.message), text?.exitCode ?? text?.code]
    .filter(Boolean).join('\n');
  // ham_merge_error_already_merged
  if (/already merged/i.test(haystack)) return 'already-merged';
  // ham_merge_error_retryable: throttling must win before generic HTTP 403.
  if (isGitHubRateLimitError(typeof text === 'string' ? { stderr } : { ...text, stderr })) return 'retryable';
  // ham_merge_error_permanent
  if (
    /match-head-commit|head.*(mismatch|changed|does not match)|not authorized|permission|authentication|bad credentials|forbidden|HTTP 401|HTTP 403|branch protection|ruleset|required check|status checks? (not|have not)|not mergeable|merge conflict|pull request.*closed|closed pull request|pr is closed|state:?\s*closed|pull request.*not open|draft/i.test(
      haystack,
    )
  ) {
    return 'permanent';
  }
  // ham_merge_error_retryable
  if (isDaemonMergeAbort(text) || isSilentDaemonMergeInterruption(text)) return 'retryable';
  if (
    /connection (?:reset|closed)|ECONNRESET|TLS handshake timeout|timeout|timed out|ETIMEDOUT|DNS|ENOTFOUND|EAI_AGAIN|EIO|Input\/output error|EAGAIN|resource temporarily unavailable|socket|HTTP 5[0-9][0-9]|502|503|504|temporar(y|ily)|try again|service unavailable|gateway/i.test(
      haystack,
    )
  ) {
    return 'retryable';
  }
  return 'unclassified';
}

/**
 * Bounded exponential backoff + jitter, mirroring the hammer loop:
 * `HAM_MERGE_BACKOFF_BASE_SECONDS * 2^(attempt-1) + int(rand()*3)` seconds.
 *
 * @param {number} attempt   1-based attempt number.
 * @param {object} [opts]
 * @param {number} [opts.baseMs]
 * @param {number} [opts.jitterSteps]
 * @param {() => number} [opts.rng]
 * @returns {number} delay in ms.
 */
export function daemonMergeBackoffMs(
  attempt,
  { baseMs = DAEMON_MERGE_DEFAULTS.backoffBaseMs, jitterSteps = DAEMON_MERGE_DEFAULTS.jitterSteps, rng = Math.random } = {},
) {
  const multiplier = 2 ** Math.max(0, attempt - 1);
  const jitterMs = Math.floor(rng() * Math.max(1, jitterSteps)) * 1000;
  return baseMs * multiplier + jitterMs;
}

function normalizeGateState(live = {}) {
  return {
    terminalReviewProof: live.terminalReviewProof,
    docsFastPath: live.docsFastPath,
    ciCost: live.ciCost,
    ciCostMode: live.ciCostMode,
    baseSha: live.baseSha,
    strictNonBlockingRemediation: live.strictNonBlockingRemediation,
    candidateHead: String(live.candidateHead ?? live.headSha ?? live.headRefOid ?? '').trim(),
    requiredChecks: Array.isArray(live.requiredChecks)
      ? live.requiredChecks
      : Array.isArray(live.statusCheckRollup)
        ? live.statusCheckRollup
        : live.requiredChecks,
    mergeable: live.mergeable,
    mergeStateStatus: live.mergeStateStatus,
    prState: String(live.prState ?? live.state ?? '').trim().toUpperCase(),
    isDraft: live.isDraft === true,
    merged: Boolean(live.merged) || String(live.prState ?? live.state ?? '').toUpperCase() === 'MERGED',
    labels: Array.isArray(live.labels) ? live.labels : undefined,
    branchProtectionRequired: live.branchProtectionRequired,
    requiredGateContext: live.requiredGateContext,
    branchProtectionRequiredContexts: Array.isArray(live.branchProtectionRequiredContexts)
      ? live.branchProtectionRequiredContexts
      : Array.isArray(live.branchProtection?.requiredContexts)
        ? live.branchProtection.requiredContexts
        : [],
  };
}

function truncateDaemonMergeDiagnostic(value) {
  const text = String(value || '');
  if (text.length <= DAEMON_MERGE_DIAGNOSTIC_MAX_CHARS) return text;
  return `...[truncated]${text.slice(-DAEMON_MERGE_DIAGNOSTIC_MAX_CHARS)}`;
}

function daemonMergeDiagnostics(mergeRes) {
  return {
    exitCode: mergeRes?.exitCode ?? null,
    signal: mergeRes?.signal ?? null,
    stderr: truncateDaemonMergeDiagnostic(mergeErrorText(mergeRes?.stderr)),
    stdout: truncateDaemonMergeDiagnostic(mergeErrorText(mergeRes?.stdout)),
  };
}

/**
 * Read the prior audit for this exact `(repo, pr, validatedHead)` and report
 * whether the daemon already recorded a PERMANENT terminal failure on it. Fails
 * open (returns false) on any read error — the guard only ever DECLINES, so a
 * false negative just means one more bounded attempt, never an unsafe merge.
 */
function priorDaemonPermanentFailure({ readAuditImpl, hqRoot, repo, prNumber, validatedHead }) {
  let doc;
  try {
    doc = readAuditImpl(hqRoot, repo, prNumber, validatedHead);
  } catch {
    return false;
  }
  if (!doc || String(doc.status || '').toLowerCase() !== 'failed-without-merge') return false;
  if (String(doc.closureAuthority || '') !== DAEMON_MERGE_CLOSURE_AUTHORITY) return false;
  const attempts = Array.isArray(doc.attempts) ? doc.attempts : [];
  const last = attempts[attempts.length - 1];
  const diagnostics = last?.mergeDiagnostics;
  if (last?.reason === 'unclassified-merge-failure' && isDaemonMergeAbort(diagnostics)) return false;
  if (last?.reason === 'permanent-merge-rejection' && MERGE_COMMAND_ECHO.test(diagnostics?.stderr ?? '')
    && classifyDaemonMergeError({ stdout: diagnostics.stdout }) !== 'permanent') return false;
  // A terminal recorded explicitly non-permanent (a gate miss read alongside a
  // transient `mergeable=UNKNOWN`) never locks the head out.
  return Boolean(last && last.permanent !== false && PERMANENT_TERMINAL_REASONS.includes(String(last.reason || '')));
}

const UNKNOWN_MERGEABILITY_ATTEMPT_LIMIT = 3;

function isUnknownMergeabilityOnly(reasons) {
  return Array.isArray(reasons) && reasons.length === 1 && reasons[0] === 'pr-mergeability-unknown';
}

/**
 * Attempt the daemon clean-path merge for a fully-clean, settled-success PR.
 *
 * The orchestration is fully dependency-injected so it is deterministic and
 * unit-testable without a live GitHub, filesystem lease, or clock. See
 * {@link DAEMON_MERGE_DISPOSITION} for the returned `disposition` contract.
 *
 * @param {object} args
 * @param {string} args.repo             `<owner>/<name>`.
 * @param {number} args.prNumber
 * @param {string} args.base             Base branch (the lease key's base).
 * @param {string} args.validatedHead    Reviewed / validated head SHA.
 * @param {string} args.verdict          Normalized eligibility verdict token
 *                                       (must be `settled-success` to clear the
 *                                       verdict gate).
 * @param {object} args.reviewState      Finding counts/states (clean gate input).
 * @param {object} args.liveGate         Initial fetched GitHub gate snapshot.
 * @param {boolean=} [args.branchProtectionRequired]
 * @param {string=} [args.requiredGateContext]
 * @param {string[]=} [args.branchProtectionRequiredContexts]
 * @param {string[]} [args.disabledRepositories] Repositories excluded from autonomous merge.
 * @param {string[]} [args.noCiRepositories] Operator-declared repositories without CI.
 * @param {string} [args.mergeMethod]    `squash` (default) | `merge`.
 * @param {string} args.hqRoot          HQ root for the audit doc.
 * @param {object} [args.auditMetadata] Extra top-level audit fields (reviewer, risk).
 * @param {string=} [args.prTitle]      PR title, used for the explicit commit subject.
 * @param {string=} [args.prBody]       PR body, used for the explicit commit body and
 *                                      protective-predecessor trailers.
 *
 * Injected collaborators (all required for the merge path; defaulted for audit):
 * @param {(options?: {verifyMerge: boolean}) => Promise<object>} args.fetchLiveGateImpl  Re-read live head+gate, or confirm the merge receipt.
 * @param {() => (object|Promise<object>)} args.acquireLeaseImpl  `{ acquired, lease, existingLease }`.
 * @param {(lease: object) => any} args.releaseLeaseImpl
 * @param {(ctx: object) => Promise<{exitCode:number, stdout?:string, stderr?:string}>} args.runMergeImpl
 * @param {(ctx: object) => Promise<object>} [args.dismissStaleRequestChangesImpl]
 * @param {(ctx: {liveGate: object}) => Promise<void>} [args.beforeMergeImpl] Runs after live eligibility, before each merge transport attempt.
 * @param {Function} [args.evaluateEligibilityImpl]
 * @param {Function} [args.writeAuditImpl]
 * @param {Function} [args.appendAuditImpl]
 * @param {Function} [args.readAuditImpl]
 * @param {() => string} [args.now]
 * @param {(ms:number) => Promise<void>} [args.sleep]
 * @param {() => number} [args.rng]
 * @param {object} [args.logger]
 * @param {number} [args.retryCap]
 * @param {number} [args.backoffBaseMs]
 * @returns {Promise<object>} `{ disposition, reason, permanent, merged, attempts, leaseAcquired, auditWritten, manualCloseRequired, reasons, liveGate }`.
 */
async function attemptDaemonCleanMergeInner({
  rootDir,
  repo,
  prNumber,
  base,
  validatedHead,
  verdict,
  docsFastPath = null,
  beforeMergeImpl = null,
  operatorApprovedEvidence: observedOperatorApproval = null,
  operatorLogins = [],
  operatorLabelActorEnforcement = 'observe',
  reviewState: reviewInput,
  liveGate = {},
  branchProtectionRequired = true,
  requiredGateContext = '',
  branchProtectionRequiredContexts = [],
  requiredCheckContexts = [],
  dispatchCheckContexts = requiredCheckContexts,
  noCiRepositories = [],
  disabledRepositories = [],
  mergeMethod = 'squash',
  flags = {},
  mergeCapabilityEnforcement = flags.mergeCapabilityEnforcement || 'observe',
  mergeCredentialClass = null,
  mergeEnv = process.env,
  hqRoot,
  auditMetadata = {},
  prTitle = '',
  prBody = '',
  protectivePredecessor = null,
  fetchProtectivePredecessorStateImpl = null,
  emitFindingImpl = null,
  strictMode = flags.strictMode ?? true,
  fetchLiveGateImpl,
  getNextAction = () => null,
  startMissingWorkflowsImpl = startMissingRequiredWorkflows,
  canStartMissingWorkflowsImpl,
  inspectMergeLeaseImpl = inspectMergeLease,
  execFileImpl,
  onGateEvidenceImpl = null,
  verifyNoCiConfiguredImpl,
  acquireLeaseImpl,
  onEligibleImpl = null,
  releaseLeaseImpl,
  runMergeImpl,
  dismissStaleRequestChangesImpl = null,
  evaluateEligibilityImpl = evaluateMergeEligibility,
  writeAuditImpl = writeAmaAuditEntry,
  appendAuditImpl = appendAmaAuditAttempt,
  readAuditImpl = readAmaAuditEntry,
  readWriterIdentityImpl = readLivePullRequestIdentity,
  signal,
  now = () => new Date().toISOString(),
  sleep = (ms, options) => sleepTimer(ms, undefined, options),
  rng = Math.random,
  logger = console,
  retryCap = DAEMON_MERGE_DEFAULTS.retryCap,
  backoffBaseMs = DAEMON_MERGE_DEFAULTS.backoffBaseMs,
} = {}) {
  const reviewState = reviewInput ?? {};
  const notTaken = (reason, extra = {}) => ({
    disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN,
    reason,
    merged: false,
    attempts: 0,
    leaseAcquired: false,
    auditWritten: false,
    ...extra,
  });
  let preLeaseChangedHold;
  async function checkWriterHold({ attempts = 0, leaseAcquired = false, auditWritten = false } = {}) {
    signal?.throwIfAborted();
    const deferred = { disposition: DAEMON_MERGE_DISPOSITION.DEFERRED, merged: false, attempts,
      leaseAcquired, auditWritten, skipMergeAgent: true, recoveryWait: true };
    let hold;
    try { hold = readHammerWriterHold(hqRoot, repo, prNumber, validatedHead, readAuditImpl); }
    catch { return { ...deferred, reason: 'merge-writer-audit-unreadable' }; }
    if (!hold) return null;
    const key = JSON.stringify(hammerWriterHoldIdentity(hold));
    // Acquisition still checks for a new audit under the lease. For the same
    // audit, the final pre-click check will require fresh changed-base evidence.
    if (leaseAcquired && !auditWritten && key === preLeaseChangedHold) return null;
    const atTarget = live => live?.prState === 'open' && live.headSha === validatedHead;
    const retain = live => !live || (atTarget(live) && !hammerWriterInputsChanged(hold, { state: 'OPEN', headSha: live.headSha,
      baseRef: live.baseBranch, baseSha: live.baseSha }));
    const observation = await observeHammerWriterHold({ rootDir, hqRoot, repo, prNumber, hold, now: Date.parse(now()),
      signal, retain, fresh: leaseAcquired, scope: 'daemon', reader: () => readWriterIdentityImpl(repo, prNumber, {
        includeBaseSha: true, env: mergeEnv, signal, timeoutMs: loadAwareTimeoutMs(5000, { maxMs: 30000 }),
      }) });
    if (!retain(observation.live)) {
      if (!leaseAcquired) preLeaseChangedHold = key;
      return null;
    }
    if (writerHoldDrainElapsed(hold, Date.parse(now())) && writerHoldOpenUnchanged(hold, observation.live)) {
      if (!leaseAcquired) return null;
      if (await reconcileHammerWriterHold({ rootDir, hqRoot, repo, prNumber, hold,
        leaseId: lease.leaseId, now: Date.parse(now()), readAuditImpl, appendAuditImpl,
        readIdentityImpl: () => readWriterIdentityImpl(repo, prNumber, { includeBaseSha: true,
          env: mergeEnv, signal, timeoutMs: loadAwareTimeoutMs(5000, { maxMs: 30000 }) }) })) {
        logger?.warn?.(`[daemon-merge] reconciled drained writer attempt ${hold.attemptNumber} under merge lease`);
        return null;
      }
    }
    return { ...deferred, reason: HAMMER_WRITER_HOLD, writerHoldObservation: observation,
      writerHoldToPage: (!observation.paged && (!observation.live || !Number.isFinite(Date.parse(hold.startedAt)))) ? hold : null };
  }

  if (isMergeDisabledForRepository(disabledRepositories, repo)) {
    let auditWritten = false;
    try {
      writeAuditImpl({ hqRoot, repo, prNumber, headSha: validatedHead,
        attempt: { outcome: 'failed-without-merge', path: DAEMON_MERGE_CLOSURE_AUTHORITY,
          attemptPhase: 'repository-merge-disabled', reason: MERGE_DISABLED_FOR_REPOSITORY,
          validatedHead }, now: now() });
      auditWritten = true;
    } catch (error) { logger?.warn?.(`[daemon-merge] repository merge disabled audit failed: ${error.message}`); }
    return notTaken(MERGE_DISABLED_FOR_REPOSITORY, { permanent: true, auditWritten });
  }

  const external = await externalContributionBlockReason(repo, prNumber, { env: mergeEnv, signal });
  if (external) return notTaken(external, { permanent: external === 'external-contribution', skipMergeAgent: true });

  const protectiveDeclaration = resolveProtectivePredecessorDeclaration({
    prBody,
    explicit: protectivePredecessor,
  });
  const malformedProtectiveLines = findMalformedProtectivePredecessorLines(prBody);
  if (!protectivePredecessor && malformedProtectiveLines.length > 0) {
    const finding = protectivePredecessorMergeWindowFinding({
      repo,
      dependentPrNumber: prNumber,
      protectorPrNumber: 0,
      outcome: 'malformed-trailer',
      detail: { malformedLines: malformedProtectiveLines },
    });
    logger?.warn?.(
      `[daemon-merge] malformed protective predecessor trailer for ${repo}#${prNumber}; holding merge`,
    );
    if (typeof emitFindingImpl === 'function') {
      try {
        await emitFindingImpl(finding);
      } catch (err) {
        logger?.warn?.(
          `[daemon-merge] protective predecessor finding emit failed for ${repo}#${prNumber}: ` +
            `${err?.message || err}`,
        );
      }
    }
    return notTaken('protective-predecessor-malformed-trailer', {
      protectivePredecessor: { malformedLines: malformedProtectiveLines },
      finding,
    });
  }
  if (protectiveDeclaration) {
    const protectorPrNumbers = Array.isArray(protectiveDeclaration.protectorPrNumbers)
      ? protectiveDeclaration.protectorPrNumbers
      : [protectiveDeclaration.protectorPrNumber];
    for (const protectorPrNumber of protectorPrNumbers) {
      if (Number(protectorPrNumber) === Number(prNumber)) {
        logger?.warn?.(
          `[daemon-merge] protective predecessor self-reference for ${repo}#${prNumber}; ignoring malformed declaration`,
        );
        continue;
      }
      let protectorState = null;
      try {
        protectorState = typeof fetchProtectivePredecessorStateImpl === 'function'
          ? await fetchProtectivePredecessorStateImpl({
              repo,
              prNumber: protectorPrNumber,
              dependentPrNumber: prNumber,
            })
          : null;
      } catch (err) {
        const reason = err?.protectivePredecessorReason || 'protective-predecessor-state-unreadable';
        logger?.warn?.(
          `[daemon-merge] protective predecessor read failed for ${repo}#${prNumber} ` +
            `protector #${protectorPrNumber}; holding merge (${reason}): ${err?.message || err}`,
        );
        return notTaken(reason, {
          protectivePredecessor: { ...protectiveDeclaration, protectorPrNumber },
        });
      }
      const protectorStateText = String(protectorState?.state ?? protectorState?.prState ?? '').trim();
      if (!protectorStateText && protectorState?.isOpen !== true && protectorState?.isOpen !== false) {
        logger?.warn?.(
          `[daemon-merge] protective predecessor state missing for ${repo}#${prNumber} ` +
            `protector #${protectorPrNumber}; holding merge`,
        );
        return notTaken('protective-predecessor-state-unreadable', {
          protectivePredecessor: { ...protectiveDeclaration, protectorPrNumber },
        });
      }
      if (isProtectorOpen(protectorState)) {
        const finding = protectivePredecessorMergeWindowFinding({
          repo,
          dependentPrNumber: prNumber,
          protectorPrNumber,
          outcome: 'held-before-merge',
        });
        logger?.warn?.(
          `[daemon-merge] protective predecessor open for ${repo}#${prNumber}; ` +
            `holding merge until protector #${protectorPrNumber} closes`,
        );
        if (typeof emitFindingImpl === 'function') {
          try {
            await emitFindingImpl(finding);
          } catch (err) {
            logger?.warn?.(
              `[daemon-merge] protective predecessor finding emit failed for ${repo}#${prNumber}: ` +
                `${err?.message || err}`,
            );
          }
        }
        return notTaken('protective-predecessor-open', {
          protectivePredecessor: { ...protectiveDeclaration, protectorPrNumber },
          finding,
        });
      }
    }
  }

  // ── Gate 1: known zero blocking findings. Exact-head advisories follow
  // the domain's remediation policy. The caller owns any hammer fallback. ─────
  const findingsPolicy = strictMode !== false && reviewState.headSha !== validatedHead
    ? { strictNonBlockingRemediation: true } : { strictNonBlockingRemediation: liveGate.strictNonBlockingRemediation };
  const reviewAllowed = isDaemonMergeReviewAllowed(reviewState, findingsPolicy);
  const operatorApprovedEvidence = strictMode !== false && !isFullyCleanSettledReview(reviewState)
    ? null : observedOperatorApproval;
  const initialOperatorOverride = hasOperatorApprovedOverride({
    operatorApprovedEvidence,
    operatorLogins,
    operatorLabelActorEnforcement,
  }, { headSha: liveGate?.candidateHead, labels: liveGate?.labels });
  const strictExactHead = strictMode !== false && Boolean(validatedHead)
    && String(reviewState.headSha || '').toLowerCase() === String(validatedHead).toLowerCase();
  const findingsBypass = !strictExactHead && initialOperatorOverride;
  if (!docsFastPath && !reviewAllowed && !findingsBypass) {
    return notTaken(resolveDaemonMergeUncleanReason(reviewState, findingsPolicy) || 'findings-unknown');
  }

  // ── Gate 2: check the real rollup and all cheap eligibility gates first. ──
  const preLease = normalizeGateState(liveGate);
  if (preLease.terminalReviewProof?.ok === false) {
    return { ...notTaken(preLease.terminalReviewProof.reason, { liveGate: preLease }),
      skipMergeAgent: true, needsOperator: preLease.terminalReviewProof.needsOperator
        ?? (preLease.terminalReviewProof.reason === 'terminal-review-evidence-unavailable' ? false : undefined),
      recoveryWait: !preLease.terminalReviewProof.needsOperator,
      retryAfterMs: preLease.terminalReviewProof.needsOperator ? undefined : 300_000 };
  }
  let noCiEvidence = null;
  const evaluateGate = (gate, evidence = null) => evaluateEligibilityImpl({
    terminalReviewProof: gate.terminalReviewProof,
    docsFastPath: gate.docsFastPath,
    ciCost: gate.ciCost,
    ciCostMode: gate.ciCostMode,
    ...(docsFastPath ? {} : { reviewedHead: reviewState.headSha }),
    strictNonBlockingRemediation: gate.strictNonBlockingRemediation,
    verdict,
    operatorApprovedEvidence,
    operatorLogins,
    operatorLabelActorEnforcement,
    leaseHeld: true,
    requiredChecks: evidence ? true : gate.requiredChecks,
    mergeable: gate.mergeable,
    mergeStateStatus: gate.mergeStateStatus,
    prState: gate.prState,
    // Only live proof for an opted-in repository authorizes this call's waiver.
    branchProtectionRequired: evidence ? false : branchProtectionRequired,
    requiredGateContext,
    branchProtectionRequiredContexts:
      gate.branchProtectionRequiredContexts?.length > 0
        ? gate.branchProtectionRequiredContexts
        : branchProtectionRequiredContexts,
    requiredCheckContexts,
    candidateHead: gate.candidateHead,
    validatedHead,
    labels: gate.labels,
  });
  const canProbeNoCi = (gate, eligibility) =>
    Array.isArray(noCiRepositories) && noCiRepositories.some((entry) =>
      typeof entry === 'string' && entry.toLowerCase() === repo.toLowerCase()) &&
    isFullyCleanSettledReview(reviewState) && verdict === 'settled-success' &&
    Array.isArray(gate.requiredChecks) && gate.requiredChecks.length === 0 &&
    requiredCheckContexts.length === 0 &&
    typeof verifyNoCiConfiguredImpl === 'function' &&
    eligibility.reasons.includes('ci-not-green') &&
    // Missing required gate protection is the only additional miss proof may
    // waive. Conflicts, holds, stale heads, and unreadable gates never probe.
    eligibility.reasons.every((reason) =>
      reason === 'ci-not-green' || reason === 'branch-protection-missing-gate');
  const authorizeNoCi = async (gate) => {
    try {
      return await verifyNoCiConfiguredImpl({ head: gate.candidateHead });
    } catch (err) {
      logger?.warn?.(`[daemon-merge] CI configuration read failed for ${repo}#${prNumber}: ${err?.message || err}`);
      if (isTransientGhError(err)) throw err;
      // Permission, unsupported CLI, and malformed-data failures decline the
      // exception and preserve the original eligibility/hammer route.
      return null;
    }
  };
  if (preLease.isDraft) return notTaken('pr-is-draft');
  let preEligibility = evaluateGate(preLease);
  if (canProbeNoCi(preLease, preEligibility)) {
    // Gate 3 may short-circuit probe work, but not ordinary ineligible heads.
    if (priorDaemonPermanentFailure({ readAuditImpl, hqRoot, repo, prNumber, validatedHead })) {
      return notTaken('prior-daemon-terminal-failure');
    }
    try {
      noCiEvidence = await authorizeNoCi(preLease);
    } catch {
      return { ...notTaken('gate-read-failed'), disposition: DAEMON_MERGE_DISPOSITION.DEFERRED,
        permanent: false };
    }
    preEligibility = evaluateGate(preLease, noCiEvidence);
  }
  if (noCiEvidence) onGateEvidenceImpl?.({ ...preLease, requiredChecks: true });
  const preLeaseUnknown = !preEligibility.eligible && isUnknownMergeabilityOnly(preEligibility.reasons);
  const missingOnly = (gate, eligibility) => gate.prState === 'OPEN' && !gate.isDraft
    && eligibility.reasons.length === 1 && eligibility.reasons[0] === 'ci-not-green'
    && gate.candidateHead === validatedHead
    && hasUnreservedMissingRequiredContexts({ rootDir, repo, prNumber, headSha: validatedHead,
      rollup: gate.requiredChecks, requiredContexts: dispatchCheckContexts });
  const preLeaseMissing = missingOnly(preLease, preEligibility);
  if (!preEligibility.eligible && !preLeaseUnknown && !preLeaseMissing) {
    const docsReviewRequired = docsFastPath && preLease.candidateHead === validatedHead
      && docsGateRefusal(preLease, preEligibility.reasons).reviewRequired;
    return notTaken('not-eligible', { reasons: preEligibility.reasons, liveGate: preLease,
      ...(docsReviewRequired ? { docsReviewRequired: true } : {}) });
  }
  const canTakeAction = (selected, missing) => !selected
    || (selected.action === 'daemon-merge' && selected.actor === 'daemon' && selected.queue?.intent === 'daemon')
    || (missing && selected.action === 'wait-for-CI' && selected.reason === 'checks-pending');
  const selected = getNextAction();
  if (!canTakeAction(selected, preLeaseMissing)) return notTaken(selected.reason);
  // ── Gate 3: preserve the original order for the general path. ─────────────
  if (priorDaemonPermanentFailure({ readAuditImpl, hqRoot, repo, prNumber, validatedHead })) {
    return notTaken('prior-daemon-terminal-failure');
  }

  // Count existing exact-head terminal receipts so queue consumption and
  // watcher restarts cannot reopen the UNKNOWN sampling budget.
  const exhaustedUnknown = () => {
    if (!preLeaseUnknown) return false;
    try {
      const audit = readAuditImpl(hqRoot, repo, prNumber, validatedHead);
      return (audit?.attempts || []).filter(attempt => attempt?.attemptPhase === 'daemon-failed'
        && attempt.outcome === 'failed-without-merge' && attempt.reason === 'gate-read-failed'
        && isUnknownMergeabilityOnly(attempt.eligibilityReasons)).length >= UNKNOWN_MERGEABILITY_ATTEMPT_LIMIT;
    } catch (error) {
      logger?.warn?.(`[daemon-merge] cannot read UNKNOWN retry budget: ${error.message}`);
      return true;
    }
  };
  const unknownBudgetRefusal = extra => notTaken('gate-read-failed', {
    reasons: preEligibility.reasons, liveGate: preLease, ...extra,
  });
  if (exhaustedUnknown()) return unknownBudgetRefusal();

  // Durable exact-head budget, independent of queue scheduling. A restart must
  // neither reset the record budget nor append audit rows on every parked tick.
  let recordFailures = [];
  if (docsFastPath) {
    try {
      const prior = readAuditImpl(hqRoot, repo, prNumber, validatedHead);
      recordFailures = (prior?.attempts || []).filter(attempt =>
        attempt.reason === 'attestation-record-failed');
    } catch (error) {
      return { ...notTaken('attestation-retry-state-unreadable'),
        disposition: DAEMON_MERGE_DISPOSITION.DEFERRED,
        error: attestationRecordErrorDetails(error).error };
    }
    if (recordFailures.length >= DOCS_RECORD_MAX_FAILURES) {
      return { ...notTaken('attestation-record-retry-exhausted'),
        disposition: DAEMON_MERGE_DISPOSITION.DEFERRED, needsOperator: true };
    }
    const retryAfter = recordFailures.at(-1)?.retryAfter;
    if (retryAfter && Date.parse(now()) < Date.parse(retryAfter)) {
      return { ...notTaken('attestation-record-backoff'),
        disposition: DAEMON_MERGE_DISPOSITION.DEFERRED, retryAfter };
    }
  }

  // Never replace an unavailable author title with a permanent placeholder.
  if (!String(prTitle ?? '').trim()) {
    return { ...notTaken('merge-title-missing'), disposition: DAEMON_MERGE_DISPOSITION.DEFERRED };
  }

  const preLeaseWriterHold = await checkWriterHold();
  if (preLeaseWriterHold) return preLeaseWriterHold;
  if (preLeaseMissing && canStartMissingWorkflowsImpl && !(await canStartMissingWorkflowsImpl())) {
    return notTaken('pending-required-checks', { liveGate: preLease, reasons: preEligibility.reasons,
      disposition: DAEMON_MERGE_DISPOSITION.DEFERRED, recoveryWait: true, skipMergeAgent: true,
      mergeNotInvoked: true });
  }

  // Observability sees the live, head-bound eligibility decision before lease
  // contention can defer it. Observer failures never change merge authority.
  let observedEligibility = false;
  const observeEligibility = async () => {
    if (observedEligibility || typeof onEligibleImpl !== 'function') return;
    observedEligibility = true;
    try { await onEligibleImpl({ repo, prNumber, headSha: validatedHead }); }
    catch (error) { logger?.warn?.(`[daemon-merge] eligibility observation failed: ${error.message}`); }
  };
  if (preEligibility.eligible) await observeEligibility();

  // ── Acquire the merge lease for the head. Contention defers cleanly. ───────
  let leaseResult;
  try {
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      leaseResult = await acquireLeaseImpl({ repo, base, prNumber, head: validatedHead });
      if (leaseResult?.acquired || leaseResult?.parked || leaseResult?.reason === 'no-merge-backoff'
        || attempt >= DAEMON_LEASE_CONTENTION_RETRY_DELAYS_MS.length) break;
      await sleep(loadAwareTimeoutMs(DAEMON_LEASE_CONTENTION_RETRY_DELAYS_MS[attempt]), { signal: signal ?? undefined });
    }
  } catch (err) {
    signal?.throwIfAborted();
    logger?.warn?.(
      `[daemon-merge] lease acquisition error for ${repo}#${prNumber}@${validatedHead}: ${err?.message || err}`,
    );
    return {
      disposition: DAEMON_MERGE_DISPOSITION.DEFERRED,
      reason: 'lease-acquire-error',
      merged: false,
      attempts: 0,
      leaseAcquired: false,
      auditWritten: false,
    };
  }
  if (!leaseResult?.acquired) {
    signal?.throwIfAborted();
    return {
      disposition: DAEMON_MERGE_DISPOSITION.DEFERRED,
      reason: leaseResult?.reason || 'lease-contended',
      ...(leaseResult?.parked ? { parked: true, retry: leaseResult.retry } : {}),
      queuePosition: leaseResult?.queuePosition ?? null,
      waitMessage: `waiting for the merge lease, position ${leaseResult?.queuePosition ?? 'unknown'}`,
      merged: false,
      attempts: 0,
      leaseAcquired: false,
      auditWritten: false,
      existingLease: leaseResult?.existingLease || leaseResult?.lease || null,
    };
  }
  const lease = leaseResult.lease || leaseResult;

  // Everything past here holds the lease — release it on every exit path.
  let releaseOutcome;
  const releaseLease = () => {
    try {
      releaseLeaseImpl(lease, { merged: releaseOutcome?.merged === true,
        terminal: releaseOutcome?.permanent === true || releaseOutcome?.disposition === DAEMON_MERGE_DISPOSITION.NOT_TAKEN,
        yielded: (!releaseOutcome && signal?.aborted === true)
          || (releaseOutcome?.merged === false && releaseOutcome?.permanent !== true
            && ![HAMMER_WRITER_HOLD, 'merge-writer-audit-unreadable'].includes(releaseOutcome?.reason)),
        reason: !releaseOutcome && signal?.aborted === true
          ? 'operation-aborted' : (releaseOutcome?.reason || 'holder-exception') });
    } catch (err) {
      logger?.warn?.(
        `[daemon-merge] lease release failed for ${repo}#${prNumber}@${validatedHead}: ${err?.message || err}`,
      );
    }
  };

  try {
  releaseOutcome = await (async () => {
  if (exhaustedUnknown()) return unknownBudgetRefusal({ leaseAcquired: true });
  // A hammer can leave an unresolved intent between the local check and
  // acquisition. Recheck under this lease before starting the daemon attempt.
  const acquiredWriterHold = await checkWriterHold({ leaseAcquired: true });
  if (acquiredWriterHold) return acquiredWriterHold;
  // ── Bootstrap the daemon-merge audit doc (in_progress). If we can't even
  // record intent, don't merge — release and defer. ─────────────────────────
  const auditKeys = { hqRoot, repo, prNumber, headSha: validatedHead };
  const flagState = {
    autonomousMergeExecutionEnabled: flags.autonomousMergeExecutionEnabled !== false,
    strictMode: strictMode !== false,
  };
  const closureAuthority = auditMetadata.closureAuthority || DAEMON_MERGE_CLOSURE_AUTHORITY;
  const commitBody = buildMergeCommitBody({ prTitle, prBody, trailers: auditMetadata.closeTrailers || `Closed-By: ${closureAuthority}`,
    selfPrNumber: prNumber, repo, publicCoauthors: publicCoauthorIdentities(repo), reviewerHeadSha: validatedHead });
  const auditMetadataDoc = {
    ...auditMetadata,
    closingKeywordRewrites: commitBody.rewrites,
    ...(noCiEvidence ? { ciConfigurationAdmission: noCiEvidence } : {}),
    closureAuthority,
    flagState,
  };
  try {
    writeAuditImpl({
      ...auditKeys,
      attempt: {
        outcome: 'in_progress',
        path: closureAuthority,
        attemptPhase: 'daemon-pre-merge',
        closingKeywordRewrites: commitBody.rewrites,
        validatedHead,
        mergeMethod,
        preMergeReasons: [],
        eligibilityReasons: [],
        flagState,
      },
      metadata: auditMetadataDoc,
      now: now(),
    });
  } catch (err) {
    logger?.warn?.(
      `[daemon-merge] audit bootstrap failed for ${repo}#${prNumber}@${validatedHead}; not merging: ${err?.message || err}`,
    );
    return {
      disposition: DAEMON_MERGE_DISPOSITION.DEFERRED,
      reason: 'audit-init-failed',
      merged: false,
      attempts: 0,
      leaseAcquired: true,
      auditWritten: false,
    };
  }

  // ── Bounded merge loop under the held lease. ───────────────────────────────
  const admittedWithNoCi = Boolean(noCiEvidence);
  let attempts = 0;
  let merged = false;
  let terminal = null; // { reason, permanent, reasons }

  while (attempts < retryCap && !merged && !terminal) {
    attempts += 1;

    // Re-read the LIVE head/gate before every attempt (retry included).
    let live;
    try {
      live = normalizeGateState(await fetchLiveGateImpl());
    } catch (err) {
      logger?.warn?.(`[daemon-merge] live gate/configuration read failed for ${repo}#${prNumber}: ${err?.message || err}`);
      // A gate read failure is transient by construction here (the network read
      // itself failed). Retry within the bounded budget; exhausting it is a
      // fail-closed, non-permanent terminal (next tick may re-attempt).
      if (attempts >= retryCap) {
        terminal = { reason: 'gate-read-failed', permanent: false };
        break;
      }
      await sleep(daemonMergeBackoffMs(attempts, { baseMs: backoffBaseMs, rng }));
      continue;
    }

    // Already merged at the validated head → success (idempotent re-entry).
    if (live.merged && live.candidateHead === validatedHead) {
      merged = true;
      break;
    }
    // MISSING head ≠ MOVED head — the two branches below must stay distinct.
    // An empty candidateHead means the read itself was incomplete (GraphQL
    // field blip, partial gh output): we know nothing new about the PR, so it
    // is a TRANSIENT retry within the bounded budget, and we must never
    // substitute the earlier validatedHead for the missing live value — that
    // would let a merge proceed on a head nobody just observed. Exhaustion is
    // fail-closed but NON-permanent ('gate-read-failed'): the next tick may
    // re-attempt with fresh reads.
    if (!live.candidateHead) {
      if (attempts >= retryCap) {
        terminal = { reason: 'gate-read-failed', permanent: false };
        break;
      }
      await sleep(daemonMergeBackoffMs(attempts, { baseMs: backoffBaseMs, rng }));
      continue;
    }
    // Live head moved off the validated head → permanent for this head.
    // This is POSITIVE evidence of head movement (someone pushed), which
    // invalidates the review the merge authority rests on — no retry can fix
    // it for THIS validatedHead. 'stale-head' is in PERMANENT_TERMINAL_REASONS
    // so later ticks skip the daemon path for this head (Gate 3); the new head
    // gets its own review/audit/lease lifecycle.
    if (live.candidateHead !== validatedHead) {
      terminal = { reason: 'stale-head', permanent: true };
      break;
    }
    // A clean, worker-attributed merge does not depend on a redundant approval.
    // The wrapper marks operator-accountable merges explicitly in audit metadata.
    const approvalRequired =
      !reviewAllowed ||
      String(verdict || '').trim().toLowerCase() !== 'settled-success' ||
      auditMetadata.closureAuthority === 'daemon-operator-approved-override';
    if (initialOperatorOverride && approvalRequired && !hasOperatorApprovedOverride({
      operatorApprovedEvidence,
      operatorLogins,
      operatorLabelActorEnforcement,
    }, { headSha: live.candidateHead, labels: live.labels })) {
      terminal = { reason: 'operator-approval-no-longer-current', permanent: false };
      break;
    }
    // Re-verify the full gate on the fresh read (CI could have gone red, the PR
    // could have been closed, mergeable could have flipped).
    if (live.terminalReviewProof?.ok === false) {
      terminal = { reason: live.terminalReviewProof.reason, permanent: false,
        closureHold: { ...live.terminalReviewProof, retryAfterMs: live.terminalReviewProof.needsOperator ? undefined : 300_000 },
        mergeNotInvoked: attempts === 1 };
      break;
    }
    let elig = evaluateGate(live);
    noCiEvidence = null;
    if (canProbeNoCi(live, elig)) {
      try {
        noCiEvidence = await authorizeNoCi(live);
      } catch {
        if (attempts >= retryCap) {
          terminal = { reason: 'gate-read-failed', permanent: false };
          break;
        }
        await sleep(daemonMergeBackoffMs(attempts, { baseMs: backoffBaseMs, rng }));
        continue;
      }
      elig = evaluateGate(live, noCiEvidence);
    }
    if (noCiEvidence) onGateEvidenceImpl?.({ ...live, requiredChecks: true });
    if (live.isDraft) { terminal = { reason: 'pr-is-draft', permanent: true }; break; }
    // A revoked proof or newly appearing CI is a changing gate, not a permanent
    // rejection of this head. The next tick must evaluate the real rollup.
    const noCiRevoked = admittedWithNoCi && !noCiEvidence && !elig.eligible &&
      !live.requiredChecks?.some(check => ['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'ERROR'].includes(String(check.conclusion || check.state || '').toUpperCase())) &&
      elig.reasons.every((reason) =>
        reason === 'ci-not-green' || reason === 'branch-protection-missing-gate');
    const liveMissing = missingOnly(live, elig);
    if (!elig.eligible && !liveMissing) {
      // Re-sample UNKNOWN within the attempt budget. Only a fully observed
      // gate failure can permanently refuse this head.
      const docsRefusal = docsFastPath ? docsGateRefusal(live, elig.reasons) : null;
      const isTransientRead = reason => TRANSIENT_GATE_READ_REASONS.has(reason)
        || (reason === 'ci-not-green' && docsRefusal?.checksUnsettled);
      const transientReadOnly = elig.reasons.length > 0 && elig.reasons.every(isTransientRead);
      const hasTransientRead = elig.reasons.some(isTransientRead);
      if (elig.reasons.includes('pr-mergeability-unknown') && attempts < retryCap) {
        await sleep(daemonMergeBackoffMs(attempts, { baseMs: backoffBaseMs, rng }));
        continue;
      }
      terminal = {
        reason: transientReadOnly ? 'gate-read-failed' : 'gate-not-eligible',
        permanent: !hasTransientRead && !noCiRevoked && !(preLeaseMissing
          && elig.reasons.length === 1 && elig.reasons[0] === 'ci-not-green'
          && classifyCheckRollup(live.requiredChecks, { requiredContexts: requiredCheckContexts }) === 'PENDING'),
        docsReviewRequired: docsRefusal?.reviewRequired,
        reasons: elig.reasons,
        liveGate: live,
      };
      break;
    }

    const selected = getNextAction();
    if (!canTakeAction(selected, liveMissing)) return notTaken(selected.reason, { liveGate: live });
    if (preLeaseUnknown) await observeEligibility();

    const mergeCapability = evaluateMergeCapabilityEnforcement({
      enforcement: mergeCapabilityEnforcement,
      credentialClass: mergeCredentialClass,
      env: mergeEnv,
      logger,
      surface: closureAuthority,
      repo,
      prNumber,
      head: validatedHead,
      mergeMethod,
    });
    if (!mergeCapability.allowed) {
      terminal = {
        reason: mergeCapability.reason || 'builder-token-merge-refused',
        permanent: true,
        tokenClass: mergeCapability.tokenClass,
        tokenSource: mergeCapability.tokenSource,
      };
      break;
    }

    if (liveMissing) {
      const stillOwns = () => {
        const current = inspectMergeLeaseImpl({ rootDir, repo, base });
        return current.lease?.leaseId === lease.leaseId && Boolean(lease.leaseId)
          && Number(current.lease.holderPr) === prNumber && current.lease.holderHead === validatedHead
          && !current.pastDeadline && current.holderLiveness === 'live'
          && canTakeAction(getNextAction(), true);
      };
      if (rootDir && (!canStartMissingWorkflowsImpl || await canStartMissingWorkflowsImpl())) {
        await startMissingWorkflowsImpl({ rootDir, repo, prNumber, headSha: validatedHead, base, baseSha: live.baseSha,
          rollup: live.requiredChecks, requiredContexts: dispatchCheckContexts, stillOwns,
          execFileImpl, env: mergeEnv, signal, logger });
      }
      return { ...notTaken('pending-required-checks', { liveGate: live, leaseAcquired: true, reasons: elig.reasons }),
        disposition: DAEMON_MERGE_DISPOSITION.DEFERRED, recoveryWait: true, skipMergeAgent: true,
        mergeNotInvoked: true };
    }

    if (typeof dismissStaleRequestChangesImpl === 'function') {
      try {
        const dismissal = await dismissStaleRequestChangesImpl({
          repo,
          prNumber,
          head: validatedHead,
          mergeMethod,
          base,
          closureAuthority,
        });
        logger?.log?.(JSON.stringify({
          schemaVersion: 1,
          event: 'ama.stale_request_changes.dismissal',
          repo,
          pr: prNumber,
          headSha: validatedHead,
          closureAuthority,
          attempted: Number(dismissal?.attempted || 0),
          dismissed: Array.isArray(dismissal?.dismissed) ? dismissal.dismissed.map((review) => review.id).filter(Boolean) : [],
          ok: true,
        }));
      } catch (err) {
        logger?.warn?.(
          `[daemon-merge] stale Request changes dismissal failed for ` +
            `${repo}#${prNumber}@${String(validatedHead || '').slice(0, 12)}; ` +
            `continuing with merge: ${err?.message || err}`,
        );
        logger?.log?.(JSON.stringify({
          schemaVersion: 1,
          event: 'ama.stale_request_changes.dismissal',
          repo,
          pr: prNumber,
          headSha: validatedHead,
          closureAuthority,
          ok: false,
          error: String(err?.message || err),
          reviewId: err?.review?.id || null,
          dismissedBeforeFailure: Array.isArray(err?.dismissed)
            ? err.dismissed.map((review) => review.id).filter(Boolean)
            : [],
          failOpenForMerge: true,
        }));
      }
    }

    // Attest only after this attempt's live eligibility/capability checks. A
    // retry must pass those checks again before reusing the recorded envelope.
    if (docsFastPath) {
      auditMetadataDoc.docsFastPath = live.docsFastPath;
      // Append preserves top-level provenance, so refresh it through the
      // metadata writer before recording authority or attempting the merge.
      try {
        writeAuditImpl({ ...auditKeys, metadata: auditMetadataDoc, now: now(),
          attempt: { outcome: 'in_progress', path: closureAuthority,
            attemptPhase: 'daemon-pre-merge', validatedHead, mergeMethod } });
      } catch (error) {
        return { disposition: DAEMON_MERGE_DISPOSITION.DEFERRED,
          reason: 'audit-init-failed', merged: false, attempts, leaseAcquired: true,
          auditWritten: false, error: String(error.message) };
      }
    }
    if (beforeMergeImpl) {
      try { await beforeMergeImpl({ liveGate: live }); }
      catch (error) {
        const details = attestationRecordErrorDetails(error);
        const exhausted = docsFastPath && recordFailures.length + 1 >= DOCS_RECORD_MAX_FAILURES;
        const retryAfter = docsFastPath && !exhausted
          ? new Date(Date.parse(now()) + DOCS_RECORD_BACKOFF_BASE_MS * 2 ** recordFailures.length).toISOString() : null;
        try {
          appendAuditImpl({ ...auditKeys, now: now(),
            attempt: { outcome: 'deferred', reason: 'attestation-record-failed',
              permanent: false, retryAfter, needsOperator: Boolean(exhausted),
              parkReason: exhausted ? 'attestation-record-retry-exhausted' : null,
              ...details } });
        } catch (auditError) {
          logger?.warn?.(`[daemon-merge] attestation failure audit unavailable: ${attestationRecordErrorDetails(auditError).error}`);
          return { disposition: DAEMON_MERGE_DISPOSITION.DEFERRED,
            reason: 'attestation-failure-audit-unavailable', merged: false, ...details };
        }
        return { disposition: DAEMON_MERGE_DISPOSITION.DEFERRED,
          reason: exhausted ? 'attestation-record-retry-exhausted' : 'attestation-record-failed',
          merged: false, retryAfter, needsOperator: Boolean(exhausted), ...details };
      }
    }

    // A hammer may have released the shared lease with its write still
    // unresolved. Check under the lease acquired by this daemon attempt.
    const writerDeferred = await checkWriterHold({ attempts, leaseAcquired: true, auditWritten: true });
    if (writerDeferred) return writerDeferred;

    // Click the button.
    let mergeRes;
    try {
      mergeRes = await runMergeImpl({ repo, prNumber, head: validatedHead, mergeMethod, base, body: commitBody.text, subject: commitBody.subject });
    } catch (err) {
      mergeRes = daemonMergeFailure(err);
    }
    if (Number(mergeRes?.exitCode ?? 1) === 0) {
      merged = true;
      break;
    }
    // A live safety hold prevented the transport from clicking merge. Keep
    // its reason and re-walkability; it is not a permanent merge rejection.
    if (['stacked-base-merged', 'stacked-base-read-failed', 'review-changed-since-validation',
      'operator-review-changes-requested', 'terminal-review-evidence-unavailable', 'terminal-review-issuer-unverifiable',
      'live-head-moved-before-merge'].includes(mergeRes?.closureHold?.reason)
      || mergeRes?.closureHold?.reason?.startsWith('fleet-stop-')) {
      terminal = { reason: mergeRes.closureHold.reason, permanent: false,
        closureHold: { ...mergeRes.closureHold, retryAfterMs: mergeRes.closureHold.retryAfterMs
          ?? (['operator-review-changes-requested', 'review-changed-since-validation',
            'terminal-review-evidence-unavailable'].includes(mergeRes.closureHold.reason) ? 300_000 : undefined) },
        mergeNotInvoked: attempts === 1 && mergeRes.mergeNotInvoked === true };
      break;
    }
    const cls = classifyDaemonMergeError(mergeRes);
    if (cls === 'already-merged') {
      merged = true;
      break;
    }
    // Cancellation belongs to the lease owner. Only a live owner can retry a
    // subprocess abort, and it must re-read the PR before another merge call.
    if (signal?.aborted) {
      logger?.warn?.(JSON.stringify({ event: 'daemon-merge-operation-aborted', repo, prNumber,
        head: validatedHead, attempts, mergeDiagnostics: daemonMergeDiagnostics(mergeRes) }));
      return { ...notTaken('operation-aborted', { attempts, leaseAcquired: true, auditWritten: true }),
        disposition: DAEMON_MERGE_DISPOSITION.DEFERRED, permanent: false };
    }
    if (cls === 'permanent') {
      terminal = {
        reason: 'permanent-merge-rejection',
        permanent: true,
        mergeDiagnostics: daemonMergeDiagnostics(mergeRes),
      };
      break;
    }
    if (cls === 'unclassified') {
      terminal = {
        reason: 'unclassified-merge-failure',
        permanent: true,
        mergeDiagnostics: daemonMergeDiagnostics(mergeRes),
      };
      break;
    }
    // Retryable: back off within the bounded budget, then re-read + re-attempt.
    if (attempts >= retryCap) {
      terminal = {
        reason: 'merge-retry-budget-exhausted',
        permanent: false,
        mergeDiagnostics: daemonMergeDiagnostics(mergeRes),
      };
      break;
    }
    logger?.log?.(
      `[daemon-merge] transient gh pr merge failure for ${repo}#${prNumber}@${validatedHead}; ` +
        `retrying ${attempts}/${retryCap}`,
    );
    await sleep(daemonMergeBackoffMs(attempts, { baseMs: backoffBaseMs, rng }));
  }

  if (!merged && !terminal) {
    // Defensive: loop fell through without a decision (retryCap === 0, etc.).
    terminal = { reason: 'merge-retry-budget-exhausted', permanent: false };
  }

  // Write the terminal audit before lease release. Transient reads cannot
  // mark a clean head for manual close.
  const terminalHasTransientRead = (terminal?.reasons || []).some((r) =>
    TRANSIENT_GATE_READ_REASONS.has(r));
  const cleanParkManualCloseRequired = !merged && terminal?.reason !== 'gate-read-failed' &&
    !terminal?.reason?.startsWith('fleet-stop-') &&
    !(terminal?.reason === 'gate-not-eligible' && terminal?.permanent === false) &&
    !terminalHasTransientRead && isFullyCleanSettledReview(reviewState);
  let auditWritten = false;
  try {
    if (merged) {
      appendAuditImpl({
        ...auditKeys,
        attempt: {
          outcome: 'succeeded',
          path: closureAuthority,
          attemptPhase: 'daemon-merged',
          reason: 'merged',
          ...(noCiEvidence ? { ciConfiguration: noCiEvidence } : {}),
          validatedHead,
          mergeMethod,
          attempts,
          eligibilityReasons: [],
          flagState,
        },
        now: now(),
      });
    } else {
      appendAuditImpl({
        ...auditKeys,
        attempt: {
          outcome: terminal.closureHold ? 'deferred' : 'failed-without-merge',
          path: closureAuthority,
          attemptPhase: terminal.closureHold ? 'daemon-deferred' : 'daemon-failed',
          reason: terminal.reason,
          ...(terminal.historyReadError ? { historyReadError: terminal.historyReadError } : {}),
          permanent: Boolean(terminal.permanent),
          ...(terminal.reasons ? { preMergeReasons: terminal.reasons } : {}),
          eligibilityReasons: terminal.reasons || [],
          flagState,
          ...(terminal.mergeDiagnostics ? { mergeDiagnostics: terminal.mergeDiagnostics } : {}),
          ...(terminal.tokenClass ? { tokenClass: terminal.tokenClass } : {}),
          ...(terminal.tokenSource ? { tokenSource: terminal.tokenSource } : {}),
          ...(cleanParkManualCloseRequired
            ? { manualCloseRequired: true, operatorAction: 'clean-pr-parked-manual-close-required' }
            : {}),
          validatedHead,
          mergeMethod,
          attempts,
        },
        now: now(),
      });
    }
    auditWritten = true;
  } catch (err) {
    logger?.warn?.(
      `[daemon-merge] terminal audit append failed for ${repo}#${prNumber}@${validatedHead}: ${err?.message || err}`,
    );
  }

  if (merged) {
    logger?.log?.(
      `[daemon-merge] merged ${repo}#${prNumber}@${validatedHead} inline after ${attempts} attempt(s)`,
    );
    return {
      disposition: DAEMON_MERGE_DISPOSITION.MERGED,
      reason: 'merged',
      merged: true,
      attempts,
      leaseAcquired: true,
      auditWritten,
    };
  }
  logger?.warn?.(
    `[daemon-merge] fail-closed for ${repo}#${prNumber}@${validatedHead}: ${terminal.reason} ` +
      // Name the exact eligibility gate(s) behind a generic `gate-not-eligible`
      // (e.g. ci-not-green) so the operator log is self-diagnosing.
      (Array.isArray(terminal.reasons) && terminal.reasons.length ? `gates=${terminal.reasons.join(',')} ` : '') +
      `(after ${attempts} attempt(s); no hammer spawned` +
      (cleanParkManualCloseRequired ? '; clean PR parked — manual close required' : '') +
      ')' +
      (terminal.mergeDiagnostics
        ? ` stderr=${JSON.stringify(terminal.mergeDiagnostics.stderr)} stdout=${JSON.stringify(terminal.mergeDiagnostics.stdout)}`
        : ''),
  );
  return {
    disposition: DAEMON_MERGE_DISPOSITION.FAILED_CLOSED,
    reason: terminal.reason,
    ...(terminal.closureHold ? { needsOperator: terminal.closureHold.needsOperator,
      skipMergeAgent: true, recoveryWait: !terminal.closureHold.needsOperator, retryAfterMs: terminal.closureHold.retryAfterMs } : {}),
    ...(terminal.mergeNotInvoked ? { mergeNotInvoked: true } : {}),
    ...(terminal.closureHold?.readError ? { readError: terminal.closureHold.readError } : {}),
    ...(terminal.historyReadError ? { historyReadError: terminal.historyReadError } : {}),
    permanent: Boolean(terminal.permanent),
    merged: false,
    attempts,
    leaseAcquired: true,
    auditWritten,
    manualCloseRequired: cleanParkManualCloseRequired,
    ...(terminal.reasons ? { reasons: terminal.reasons } : {}),
    ...(terminal.docsReviewRequired ? { docsReviewRequired: true } : {}),
    ...(terminal.liveGate ? { liveGate: terminal.liveGate } : {}),
  };
  })();
  return releaseOutcome;
  } finally {
    releaseLease();
  }
}

// Internal helpers exposed for unit tests.
export const __testables__ = Object.freeze({
  uncleanReason: resolveDaemonMergeUncleanReason,
  normalizeFindingCount,
  normalizeGateState,
  priorDaemonPermanentFailure,
  truncateDaemonMergeDiagnostic,
  PERMANENT_TERMINAL_REASONS,
});

// Verify live exact-head state before publishing success; exits without an attempt
// (disabled authority, held leases, another merger) do not claim an automation action.
export async function attemptDaemonCleanMerge(args = {}) {
  let ownMergeExecuted = false;
  let remoteMergedConfirmed = false;
  let executedAt;
  let mergedAt;
  const { writerHoldObservation, writerHoldToPage, ...result } = await attemptDaemonCleanMergeInner({ ...args,
    runMergeImpl: async (target) => {
      const response = await args.runMergeImpl(target);
      if (Number(response?.exitCode ?? 1) === 0 && !/already merged/i.test(`${response?.stdout || ''} ${response?.stderr || ''}`)) {
        ownMergeExecuted = true;
        executedAt = (args.now || (() => new Date().toISOString()))();
      }
      return response;
    },
  });
  if (writerHoldToPage && args.rootDir) {
    const hold = writerHoldToPage;
    try {
      const lane = { rootDir: args.rootDir, repo: args.repo, prNumber: args.prNumber };
      if (!readMergeLeaseHolders(lane).some(lease => lease.holderHead === hold.validatedHead)) {
        await pageHammerWriterHold({ ...lane, hold,
          now: Date.parse(args.now?.()) || Date.now(), pageImpl: args.writerHoldPageImpl });
        writerHoldObservation.paged = true;
      }
    } catch (error) {
      args.logger?.warn?.(`[daemon-merge] writer handoff delivery failed: ${error?.message || error}`);
    }
  }
  const writer = args.writeMergeActionImpl || recordMergeActionBestEffort;
  if (result.merged) {
    mergedAt = executedAt || (args.now || (() => new Date().toISOString()))();
    // Record success at the common merge boundary, independent of the caller's
    // routing/disposition handling and of the later receipt verification read.
    if (args.rootDir) {
      try {
        await observeClosureLag({ rootDir: args.rootDir, repo: args.repo, prNumber: args.prNumber,
          headSha: args.validatedHead, merged: true, mergedAt, logger: args.logger });
      } catch (error) { args.logger?.warn?.(`AMA closure-lag observation failed: ${error.message}`); }
    }
    try {
      const live = normalizeGateState(await args.fetchLiveGateImpl({ verifyMerge: true }));
      if (live.merged && live.candidateHead === args.validatedHead) {
        remoteMergedConfirmed = true;
        if (args.rootDir) {
          try {
            // Load the mirror writer after the merge to avoid the tracker/closure import cycle.
            const { persistPRStateToMirror } = await import('../review-state.mjs');
            // For external merges, leave the timestamp to lifecycle sync.
            persistPRStateToMirror(args.rootDir, { repo: args.repo, prNumber: args.prNumber,
              prState: 'merged', mergedAt: executedAt });
          } catch (error) { args.logger?.warn?.(`[daemon-merge] merged PR mirror update failed: ${error.message}`); }
        }
        if (ownMergeExecuted) writer({ hqRoot: args.hqRoot, repo: args.repo, prNumber: args.prNumber,
          headSha: args.validatedHead, merged: true, executedAt,
          producerClass: args.receiptProducerClass || 'ama-daemon' }, args.logger);
      }
    } catch (error) { args.logger?.warn?.(`[merge-action] post-merge verification unavailable: ${error.message}`); }
  } else if (!result.merged && !ownMergeExecuted && result.leaseAcquired && result.permanent
    && isExecutedMergeRefusal(result.reason)) {
    writer({ hqRoot: args.hqRoot, repo: args.repo, prNumber: args.prNumber,
      headSha: args.validatedHead, merged: false, reason: result.reason,
      producerClass: args.receiptProducerClass || 'ama-daemon' }, args.logger);
  }
  return { ...result, ...(mergedAt ? { mergedAt } : {}), remoteMergedConfirmed };
}
