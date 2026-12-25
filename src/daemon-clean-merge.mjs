import { readPrTenure, tenureReadRefusal } from './pr-tenure.mjs';
import { queueAdmissionCallback } from './finalization/queue-closer.mjs';
import { routeFinalizationWriter } from './finalization/queue-routing-boundary.mjs';
import { captureReadyFindings, resolveFindingsCaptureIdentity } from './findings-backlog.mjs';
import { requiresNonBlockingRemediation } from './ama/effective-policy.mjs';
import { observeDaemonGate, observeDaemonResult } from './ama/closure-next-action.mjs';
import { readDocsFastPath } from './docs-only.mjs';
import { emitDocsFastPathAttestation } from './reviewed-attestation.mjs';
import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';
import { readLivePullRequestIdentity } from './github-pr-identity.mjs';
import { isGitHubRateLimitError } from './rate-limit-throttle.mjs';
import { classifyReadError, guardStackedBase } from './ama/stacked-base.mjs';
import { resolveHqRoot } from './hq-root.mjs';
import { filterGitHubBody } from './github-outbound-body.mjs';
import { createHistoryReader } from './ama/history-reader.mjs';
import { verifyNoCiConfigured } from './ama/no-ci-configured.mjs';
import { observeClosureLag } from './ama/closure-lag.mjs';
import { inspectCiBootstrap, recoverCancelledChecks, emptyExternalRollup } from './ci-recovery.mjs';
import { summarizeExternalChecks } from './remediation-ci-regression.mjs';
import { ciCostMode, fetchCiCost } from './ama/ci-cost.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { hostname } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  attemptDaemonCleanMerge,
  daemonMergeFailure,
  DAEMON_MERGE_SUBPROCESS_TIMEOUT_MS,
  DAEMON_MERGE_DISPOSITION,
  execDaemonMergeCommand,
  isDaemonMergeAbort,
  isDaemonMergeReviewAllowed,
  isSilentDaemonMergeInterruption,
  isFullyCleanSettledReview,
  resolveDaemonMergeUncleanReason,
} from './ama/daemon-merge.mjs';
import { SETTLED_SUCCESS_VERDICTS, hasOperatorApprovedOverride } from './ama/eligibility.mjs';
import { readAmaAuditEntry } from './ama/audit.mjs';
import { standingOperatorReviewProof } from './ama/closer-review-proof.mjs';
import { acquireDaemonMergeLease, acquireMergeLease, releaseMergeLease, withDaemonMergeReservation } from './ama/merge-lease.mjs';
import {
  dismissStandingChangesRequestedReviewsForHead,
  fetchPullRequestRollup,
} from './github-api.mjs';
import { execGhWithRetry, isTransientGhError } from './gh-cli.mjs';
import {
  resolveDaemonWorkerIdentityForPr,
  readHeadAttestationChainForPr,
} from './daemon-worker-identity.mjs';
import {
  MERGE_AGENT_REQUESTED_LABEL,
  OPERATOR_APPROVED_LABEL,
} from './adapters/operator/github-pr-label-controls/index.mjs';
import { resolveGateStatusContext } from './adversarial-gate-context.mjs';
import { resolveRequiredCheckContextsFromCfg } from './ama/required-check-contexts.mjs';
import { fleetStopReason } from './fleet-stop.mjs';
import { kbPolicyForRepo, readUnconfirmedCommitters } from './kb-repository.mjs';

const execFileAsync = promisify(execFile);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export const AMA_LIVE_REVIEW_LOOKUP_RETRY_DELAYS_MS = [250, 1_000];

// Deliverable 1 (operator-approval auto-close lane) — the operator labels whose
// explicit, head-scoped application substitutes for hq-dispatched worker
// identity on an un-attributed PR. Order is preference order: `operator-approved`
// is the canonical operator override; `merge-agent-requested` is the documented
// operator-fallback signal. Both are operator-controlled GitHub labels observed
// with an attributable timeline actor (same trust model as the verdict-gate
// `operator-approved` override in `src/ama/eligibility.mjs`).
export const OPERATOR_MERGE_ACCOUNTABILITY_LABELS = Object.freeze([
  OPERATOR_APPROVED_LABEL,
  MERGE_AGENT_REQUESTED_LABEL,
]);

/**
 * Deliverable 1 — resolve the operator accountability that substitutes for an
 * unresolved hq-dispatched worker identity on an un-attributed PR.
 *
 * The daemon clean-merge path fails closed with `worker-identity-unresolved`
 * when a PR carries no launch-provenance (operator/agent infra-fix PRs on
 * `claude-code/*` branches, e.g. agent-os #4022/#4023/#4024). An operator's
 * explicit, head-scoped label IS the accountability that stands in for the
 * missing worker identity: the operator vouches for the merge on the record. It
 * For `operator-approved`, current-head authority can also replace the settled
 * verdict and strict-clean review gates. It does not waive green required
 * checks, mergeability, or the live-head match, and merges only under the merge
 * lease. `merge-agent-requested` substitutes for identity only.
 *
 * HEAD-SCOPING (hard invariant): the label event MUST be pinned to the EXACT
 * head the daemon is about to merge (`mergeHeadSha`). A label applied at an
 * older head is a stale approval and is refused — there is no stale-approval
 * carryover. Attributability + audit provenance (actor + event id + observed-at)
 * are mandatory, mirroring `hasValidScopedOverrideEvidence` in eligibility.mjs.
 *
 * @param {object} args
 * @param {object|null} [args.operatorApprovalEvent]  Legacy label-event for `operator-approved`.
 * @param {object|null} [args.mergeAgentRequestEvent]  Legacy label-event for `merge-agent-requested`.
 * @param {string} args.mergeHeadSha  The exact head the daemon will merge (live head).
 * @returns {{label:string, actor:string, eventId:string, observedAt:string, headSha:string}|null}
 */
export function resolveOperatorMergeAccountability({
  operatorApprovalEvent = null,
  mergeAgentRequestEvent = null,
  mergeHeadSha,
  operatorLogins = [],
  operatorLabelActorEnforcement = 'observe',
} = {}) {
  const head = String(mergeHeadSha || '').trim();
  if (!head) return null;
  const candidates = [
    { label: OPERATOR_APPROVED_LABEL, event: operatorApprovalEvent },
    { label: MERGE_AGENT_REQUESTED_LABEL, event: mergeAgentRequestEvent },
  ];
  for (const { label, event } of candidates) {
    if (!event || typeof event !== 'object') continue;
    if (label === OPERATOR_APPROVED_LABEL && !hasOperatorApprovedOverride({
      operatorApprovedEvidence: {
        applied: true,
        observedRevisionRef: event.headSha || event.head_sha || event.observedRevisionRef,
        actor: event.actor,
        eventId: event.id || event.nodeId || event.eventId || event.labelEventId || event.labelEventNodeId,
        observedAt: event.createdAt || event.created_at || event.observedAt,
      },
      operatorLogins,
      operatorLabelActorEnforcement,
    }, { headSha: head, labels: [OPERATOR_APPROVED_LABEL] })) continue;
    const eventHead = String(
      event.headSha || event.head_sha || event.observedRevisionRef || '',
    ).trim();
    // HEAD-SCOPED: exact-match the head being merged. No stale carryover.
    if (!eventHead || eventHead !== head) continue;
    const actor = String(event.actor || '').trim();
    if (!actor || actor.toLowerCase() === 'unknown') continue;
    const eventId =
      event.id || event.nodeId || event.eventId || event.labelEventId || event.labelEventNodeId || null;
    const observedAt = event.createdAt || event.created_at || event.observedAt || null;
    // Audit provenance is mandatory — an approval with no event id / timestamp
    // cannot be attributed on the record, so it fails closed.
    if (!eventId || !observedAt) continue;
    return {
      label,
      actor,
      eventId: String(eventId),
      observedAt: String(observedAt),
      headSha: head,
    };
  }
  return null;
}

/**
 * Resolve the required-checks array from a `fetchPullRequestRollup` result.
 *
 * `fetchPullRequestRollup` (src/github-api.mjs) normalizes the head commit's
 * status-check rollup onto the `checks` field — NOT `statusCheckRollup`, and the
 * head SHA onto `headRefOid` — NOT `headSha`. Reading the wrong key silently
 * yielded `undefined` → an empty required-checks array → `requiredChecksGreen([])`
 * → a spurious `ci-not-green`, so EVERY zero-finding clean PR fail-closed parked
 * on the in-loop re-fetch. The pre-lease gate only escaped it because it falls
 * back to the watcher `candidate.statusCheckRollup` snapshot (which carries the
 * raw `gh pr view --json statusCheckRollup` array), while the in-loop re-fetch
 * had no such fallback and hardcoded `[]`.
 *
 * Prefer the normalized `checks` field; fall back to `statusCheckRollup` for any
 * snapshot/mock source that still uses the raw name. Returns `null` only when
 * NEITHER field is present, so the caller can apply its own default (e.g. the
 * watcher candidate snapshot). An EMPTY `checks` array is returned as-is,
 * never masked by a stale candidate. The shared classifier rejects that empty
 * rollup; only an explicitly authorized no-CI configuration proof can
 * substitute for the daemon's CI predicate.
 */
function resolveRollupRequiredChecks(rollup) {
  if (Array.isArray(rollup?.checks)) return rollup.checks;
  if (Array.isArray(rollup?.statusCheckRollup)) return rollup.statusCheckRollup;
  return null;
}

// ── MSM-04: daemon-or-hammer merge route ─────────────────────────────────────

function isTransientAmaLiveReviewLookupError(err) {
  const haystack = [
    err?.code,
    err?.name,
    err?.message,
    err?.stderr,
    err?.stdout,
    err?.status,
    err?.statusCode,
    err?.response?.status,
    err?.response?.statusCode,
  ]
    .filter((part) => part !== undefined && part !== null)
    .map((part) => String(part))
    .join('\n')
    .toLowerCase();

  if (!haystack) return false;
  if (/\b(401|403|404|422)\b/.test(haystack)) return false;
  if (/\b(econnreset|etimedout|eai_again|enotfound|econnrefused|socket hang up)\b/.test(haystack)) {
    return true;
  }
  return (
    /\b(502|503|504)\b/.test(haystack) ||
    /timed?\s*out|timeout|tls handshake|temporary failure|temporarily unavailable/.test(haystack)
  );
}

function isGhPrNotFoundError(err) {
  const detail = [
    err?.code,
    err?.status,
    err?.statusCode,
    err?.stderr,
    err?.stdout,
    err?.message,
  ].filter(Boolean).join('\n').toLowerCase();
  return /\b404\b/.test(detail)
    || detail.includes('not found')
    || detail.includes('could not resolve to a pullrequest')
    || detail.includes('no pull requests found');
}

function protectivePredecessorStateError(reason, err) {
  const error = new Error(err?.message || String(err || reason));
  error.protectivePredecessorReason = reason;
  error.cause = err;
  if (err?.stderr) error.stderr = err.stderr;
  if (err?.stdout) error.stdout = err.stdout;
  if (err?.code) error.code = err.code;
  return error;
}

export async function fetchLatestHeadReviewBodiesWithRetry({
  repoPath,
  prNumber,
  headSha,
  authoritativeReviewerLogins,
  fetchLatestHeadReviewBodiesImpl,
  retryDelaysMs = AMA_LIVE_REVIEW_LOOKUP_RETRY_DELAYS_MS,
  logger,
  signal,
}) {
  const throwIfAborted = () => {
    if (!signal?.aborted) return;
    throw signal.reason instanceof Error ? signal.reason : new Error('aborted');
  };
  const sleep = (delayMs) => new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, delayMs);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
    };
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
  const delays = Array.isArray(retryDelaysMs) ? retryDelaysMs : [];
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      throwIfAborted();
      return await fetchLatestHeadReviewBodiesImpl(repoPath, prNumber, headSha, {
        authoritativeReviewerLogins,
        signal,
      });
    } catch (err) {
      throwIfAborted();
      if (isGitHubRateLimitError(err)) throw err;
      const canRetry = attempt < delays.length && isTransientAmaLiveReviewLookupError(err);
      if (!canRetry) throw err;
      const delayMs = Math.max(0, Number(delays[attempt]) || 0);
      logger?.warn?.(
        `[watcher] AMA live-review reconcile transient lookup failure for ` +
          `${repoPath}#${prNumber}@${headSha}; retrying in ${delayMs}ms: ${err?.message || err}`,
      );
      if (delayMs > 0) {
        await sleep(delayMs);
      }
    }
  }
  return [];
}

/**
 * Does a single durable AMA audit attempt prove that an entitled hammer
 * validated a HAM terminal-remediation for `headSha` under the merge lease?
 *
 * The hammer writes its pre-merge / terminal audit attempts (see
 * `templates/hammer-prompt.md`) only AFTER `bin/ama-check.mjs` validated the
 * exact post-remediation head: the attempt carries the
 * `ham_terminal_remediation_validated` head-match marker, its embedded
 * eligibility trace shows `hamTerminalRemediation.ok`, and `validatedHead` is
 * this head. The check is deliberately CI-INDEPENDENT — the GitHub required-check
 * gate is re-verified LIVE by `attemptDaemonCleanMerge` before any merge — so it
 * still recognizes the attempt the hammer recorded when it gave up waiting for
 * pending required CI.
 */
export function isHamTerminalRemediationValidatedAttempt(attempt, headSha) {
  if (!attempt || typeof attempt !== 'object') return false;
  if (attempt.headMatchEvidence !== 'ham_terminal_remediation_validated') return false;
  if (String(attempt.validatedHead || '') !== String(headSha || '')) return false;
  return attempt.eligibilityTrace?.trace?.hamTerminalRemediation?.ok === true;
}

/**
 * Has an entitled hammer already remediated the findings on `headSha` and
 * validated this exact head under the merge lease, per the durable AMA audit?
 *
 * This is the trust anchor for the daemon re-merge of a remediated (non-clean)
 * PR whose live hammer exited before GitHub required checks went green: the
 * hammer did the expensive remediation + provenance validation ONCE and recorded
 * it; the cheap daemon lands the PR on a later tick once CI settles, with no live
 * worker and without burning the per-head hammer retry cap. Fails closed (returns
 * false) on any read error or missing marker, so the caller simply falls through
 * to the existing capped-hammer path.
 *
 * `headSha` is a real, required argument of `readAmaAuditEntry(hqRoot, repo,
 * prNumber, headSha)` — AMA audit entries are stored PER HEAD, not per PR
 * (`amaAuditFilePath` builds `<repo>-pr-<n>-<headSha>.json` and throws when
 * `headSha` is missing), so the read is already scoped to this exact head. The
 * per-attempt `validatedHead` re-check below is belt-and-braces against an
 * injected/relocated reader that is not head-scoped.
 */
export function headHasValidatedHamTerminalRemediation({
  hqRoot,
  repo,
  prNumber,
  headSha,
  readAmaAuditEntryImpl = readAmaAuditEntry,
} = {}) {
  if (!hqRoot || !headSha) return false;
  let entry;
  try {
    entry = readAmaAuditEntryImpl(hqRoot, repo, prNumber, headSha);
  } catch {
    return false;
  }
  const attempts = Array.isArray(entry?.attempts) ? entry.attempts : [];
  return attempts.some((attempt) => isHamTerminalRemediationValidatedAttempt(attempt, headSha));
}

/**
 * MSM-03 — attempt the daemon clean-path merge for a settled review.
 *
 * Builds the injected GitHub/lease/audit collaborators from the watcher's live
 * `candidate` + `gateSnapshot` and delegates the decision + bounded merge loop
 * to `attemptDaemonCleanMerge`. The daemon uses GitHub required checks +
 * `mergeable` ONLY — it has NO local environment and NEVER runs local CI (the
 * original merge-agent state machine's fatal flaw). The merge lease shares the
 * SAME `(repo, base)` namespace under the submodule `ROOT` that the MSM-01
 * hammer's `bin/merge-lease.mjs` uses, so daemon and hammer cannot double-merge.
 *
 * Returns the `attemptDaemonCleanMerge` result. The caller short-circuits the
 * the same shared decision generation through live evidence and declines.
 */
export function runDaemonCleanMergeAttempt(args = {}) {
  // DAEMONLANEBUSY-01: a background attempt waits on the existing release-woken
  // lane wait (HAMLANEWAIT-01) instead of declining at the first busy probe.
  const legacyDeadline = Number(args.laneWaitMs) > 0
    ? new Date(Date.now() + Number(args.laneWaitMs)).toISOString() : undefined;
  const lockedBase = args.candidate?.baseBranch;
  return routeFinalizationWriter({ rootDir: args.rootDir || ROOT, cfg: args.cfg, legacyDeadline, signal: args.signal,
    lane: { repository: args.repoPath, base: lockedBase }, kind: 'daemon',
    subject: { prNumber: args.prNumber, head: args.currentPrHeadSha || args.candidate?.headSha || null },
    queue: queueAdmissionCallback({ rootDir: args.rootDir || ROOT, prNumber: args.prNumber,
      head: args.currentPrHeadSha || args.candidate?.headSha, admit: args.queueAdmission }),
    legacy: () => runLegacyDaemonCleanMergeAttempt(args, lockedBase) });
}

function runLegacyDaemonCleanMergeAttempt(args, lockedBase) {
  let shared = args.sharedNextAction;
  return withDaemonMergeReservation({ rootDir: args.rootDir || ROOT,
    repo: args.repoPath, base: lockedBase, pr: args.prNumber,
    head: args.currentPrHeadSha || args.candidate?.headSha, signal: args.signal, logger: args.logger,
  }, async onWaiterRegistered => {
    const result = await runDaemonCleanMergeAttemptInner({ ...args, lockedBase,
      onWaiterRegistered,
      getNextAction: () => shared?.decision,
      onGateSnapshot: gate => {
        shared = observeDaemonGate(shared, gate, args.passSnapshot);
        try { args.onGateSnapshot?.(gate, shared); }
        catch (error) { args.logger?.warn?.(`[watcher] closure snapshot observation failed: ${error.message}`); }
      },
    });
    shared = observeDaemonResult(shared, result, args.passSnapshot);
    return shared ? { ...result, nextActionShared: shared } : result;
  });
}

async function runDaemonCleanMergeAttemptInner({
  rootDir = ROOT,
  cfg,
  docsFastPath = null,
  publishDocsWaiver,
  readDocsFastPathImpl = readDocsFastPath,
  emitDocsFastPathAttestationImpl = emitDocsFastPathAttestation,
  pollIntervalMs,
  repoPath,
  prNumber,
  candidate,
  gateSnapshot,
  mergeabilityForGate,
  reviewState,
  reviewStateRow,
  currentPrHeadSha,
  lockedBase: base,
  operatorApprovalEvent = null,
  mergeAgentRequestEvent = null,
  logger,
  time = (_step, run) => run(),
  execFileImpl = execFileAsync,
  execGhWithRetryImpl = execGhWithRetry,
  fetchCiCostImpl = fetchCiCost,
  attemptDaemonCleanMergeImpl = attemptDaemonCleanMerge,
  fetchRollupImpl = fetchPullRequestRollup,
  inspectCiBootstrapImpl = inspectCiBootstrap,
  recoverCancelledChecksImpl = recoverCancelledChecks,
  acquireMergeLeaseImpl = acquireMergeLease,
  releaseMergeLeaseImpl = releaseMergeLease,
  readBuildCompletionSignalForPrImpl,
  dispatchSession,
  readHeadAttestationChainForPrImpl = readHeadAttestationChainForPr,
  resolveOperatorMergeAccountabilityImpl = resolveOperatorMergeAccountability,
  autonomousMergeAccountability = null,
  env = process.env,
  signal,
  onWaiterRegistered,
  authoritativeReviewerLogins = [],
  dismissStaleRequestChangesOnResolved = true,
  emitProtectivePredecessorFindingImpl = null,
  guardStackedBaseImpl = guardStackedBase,
  readLivePullRequestIdentityImpl = readLivePullRequestIdentity,
  laneWaitMs,
  onGateSnapshot = null,
  getNextAction = () => null,
} = {}) {
  const closureLagObservedAt = Date.now();
  const reportGateSnapshot = gate => {
    onGateSnapshot?.(gate);
    return gate;
  };
  const validatedHead = docsFastPath?.headSha || gateSnapshot?.reviewedHeadSha || reviewState?.headSha || null;
  const strictMode = cfg?.strictMode !== false;
  const strictFindings = requiresNonBlockingRemediation(cfg);
  const findingsPolicy = { strictNonBlockingRemediation: strictFindings };
  const reviewAllowed = isDaemonMergeReviewAllowed(reviewState, findingsPolicy);
  const NOT_TAKEN = (reason, extra = {}) => ({ disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN, reason, ...extra });
  const observedHead = currentPrHeadSha || candidate?.headSha;
  if (!docsFastPath && !strictFindings && reviewState?.nonBlockingFindingCount > 0
    && reviewState.headSha && observedHead && reviewState.headSha.toLowerCase() !== observedHead.toLowerCase()) {
    return NOT_TAKEN('stale-review-head', { reasons: ['stale-review-head'], exactHeadReview: true });
  }
  try {
    const tenure = await time('tenure', () => readPrTenure({ repo: repoPath, prNumber, rootDir, env, dispatchSession, signal }));
    signal?.throwIfAborted();
    if (tenure && (candidate?.headSha !== reviewState?.headSha || !reviewAllowed)) {
      return NOT_TAKEN('tenure-independent-review-required', { exactHeadReview: true });
    }
  } catch (error) {
    signal?.throwIfAborted();
    if (error?.name === 'AbortError') throw error;
    return NOT_TAKEN(tenureReadRefusal(error));
  }
  if (docsFastPath) await publishDocsWaiver?.();
  const stopHold = () => {
    const reason = fleetStopReason({ env });
    return reason ? { disposition: DAEMON_MERGE_DISPOSITION.DEFERRED, reason,
      merged: false, needsOperator: false, skipMergeAgent: true, recoveryWait: true } : null;
  };
  const stopped = stopHold();
  if (stopped) return stopped;
  if (candidate?.stackedBaseHold) return { disposition: DAEMON_MERGE_DISPOSITION.DEFERRED, ...candidate.stackedBaseHold };
  if (!base || !validatedHead) {
    return NOT_TAKEN('daemon-inputs-missing');
  }
  if (docsFastPath && cfg?.autonomousMergeExecutionEnabled === false) return NOT_TAKEN('autonomous-merge-execution-disabled');
  const branchProtectionRequired = cfg?.branchProtection?.required !== false;
  const requiredGateContext = resolveGateStatusContext(env);
  const branchProtectionRequiredContexts = Array.isArray(candidate?.branchProtection?.requiredContexts)
    ? candidate.branchProtection.requiredContexts
    : [];
  const hqRoot = resolveHqRoot(env);
  // The daemon path is a strict clean-merge shortcut. If the current review is
  // not daemon-clean, it must decline before spending any worker-identity reads:
  // the caller will fall through to the capped hammer, which owns final
  // remediation/merge for findings-present PRs. Resolving identity first made a
  // transient/opaque identity miss park HAM entirely even when the daemon would
  // have returned not-taken for findings.
  //
  const operatorApprovedEvidence = !strictMode || isFullyCleanSettledReview(reviewState)
    ? reviewState?.operatorApprovedEvidence || null
    : null;
  const ordinaryReviewAllowed =
    SETTLED_SUCCESS_VERDICTS.has(gateSnapshot?.settledReview?.verdict) &&
    reviewAllowed;
  // Clearing a verdict or findings gate in the inline lane requires an
  // allowlisted operator even when the broader closer policy is observing.
  const daemonOperatorActorEnforcement = ordinaryReviewAllowed
    ? cfg?.operatorLabelActorEnforcement
    : 'enforce';
  const snapshotOperatorOverride = hasOperatorApprovedOverride({
    operatorApprovedEvidence,
    operatorLogins: cfg?.operatorLogins,
    operatorLabelActorEnforcement: daemonOperatorActorEnforcement,
  }, { headSha: currentPrHeadSha || candidate?.headSha, labels: candidate?.labels });
  if (!docsFastPath && !snapshotOperatorOverride && !reviewAllowed) {
    return NOT_TAKEN(resolveDaemonMergeUncleanReason(reviewState, findingsPolicy) || 'findings-unknown');
  }
  let liveRollup = null;
  try {
    liveRollup = await time('pre-lease-rollup', () => fetchRollupImpl(repoPath, prNumber, { execFileImpl }));
  } catch (err) {
    reportGateSnapshot({ readError: true });
    logger?.warn?.(
      `[watcher] AMA daemon clean-merge live-head refresh failed for ${repoPath}#${prNumber}; ` +
        `deferring this tick: ${err?.message || err}`,
    );
    return {
      disposition: DAEMON_MERGE_DISPOSITION.DEFERRED,
      reason: 'live-head-refresh-failed',
      merged: false,
      attempts: 0,
      leaseAcquired: false,
      auditWritten: false,
      error: String(err?.message || err),
    };
  }
  const snapshotHead = String(currentPrHeadSha || candidate?.headSha || '').trim();
  const liveHead = String(liveRollup?.headSha || liveRollup?.headRefOid || '').trim();
  reportGateSnapshot({ candidateHead: liveHead, prState: liveRollup?.state,
    mergeable: liveRollup?.mergeable, mergeStateStatus: liveRollup?.mergeStateStatus,
    labels: liveRollup?.labels, requiredChecks: resolveRollupRequiredChecks(liveRollup),
    requiredCheckContexts: resolveRequiredCheckContextsFromCfg(cfg, { repository: repoPath }) });
  if (!liveHead) {
    return {
      disposition: DAEMON_MERGE_DISPOSITION.DEFERRED,
      reason: 'live-head-unresolved',
      merged: false,
      attempts: 0,
      leaseAcquired: false,
      auditWritten: false,
    };
  }
  if (snapshotHead && liveHead !== snapshotHead) {
    logger?.warn?.(
      `[watcher] AMA daemon clean-merge head moved for ${repoPath}#${prNumber}: ` +
        `snapshot=${snapshotHead.slice(0, 12)} live=${liveHead.slice(0, 12)}; deferring to re-queue`,
    );
    return {
      disposition: DAEMON_MERGE_DISPOSITION.DEFERRED,
      reason: 'pr-head-moved',
      merged: false,
      attempts: 0,
      leaseAcquired: false,
      auditWritten: false,
      snapshotHead,
      liveHead,
    };
  }
  // The production rollup always includes baseRefName. Legacy inline
  // callers with a partial rollup have no lane wait to revalidate.
  const enforceBaseCurrency = laneWaitMs > 0 || liveRollup?.baseRefName !== undefined;
  const baseRouteHold = (liveBase, readError = null) => {
    if (liveBase === base) return null;
    const reason = liveBase ? 'pr-base-moved' : 'live-base-unresolved';
    logger?.warn?.(`[watcher] AMA daemon clean-merge ${reason} for ${repoPath}#${prNumber}: locked=${base} live=${liveBase || 'unknown'}${readError ? ` readError=${readError}` : ''}`);
    return { disposition: DAEMON_MERGE_DISPOSITION.DEFERRED, reason, merged: false,
      recoveryWait: true, skipMergeAgent: true, lockedBase: base, liveBase: liveBase || null,
      ...(readError ? { readError } : {}) };
  };
  const preLeaseBaseHold = enforceBaseCurrency ? baseRouteHold(liveRollup?.baseRefName) : null;
  if (preLeaseBaseHold) return { ...preLeaseBaseHold, attempts: 0, mergeNotInvoked: true,
    leaseAcquired: false, auditWritten: false };
  const liveOperatorOverride = hasOperatorApprovedOverride({
    operatorApprovedEvidence,
    operatorLogins: cfg?.operatorLogins,
    operatorLabelActorEnforcement: daemonOperatorActorEnforcement,
  }, { headSha: liveHead, labels: liveRollup?.labels });
  if (snapshotOperatorOverride && !liveOperatorOverride && !ordinaryReviewAllowed) {
    return NOT_TAKEN('operator-approval-no-longer-current');
  }
  const reviewedHead = reviewState?.headSha ?? gateSnapshot?.reviewedHeadSha;
  if (!docsFastPath && (validatedHead !== liveHead || reviewedHead !== liveHead)) {
    return NOT_TAKEN('stale-review-head', { reasons: ['stale-review-head'], exactHeadReview: true });
  }
  // The MSM-02 predicate clears the verdict gate only for the normalized
  // `settled-success` token; a settled-success review verdict maps to it, and
  // anything else stays raw so the predicate refuses it.
  const settledVerdict = docsFastPath ? 'docs-fast-path' : SETTLED_SUCCESS_VERDICTS.has(gateSnapshot?.settledReview?.verdict)
    ? 'settled-success'
    : String(gateSnapshot?.settledReview?.verdict || '');
  const mergeMethod = cfg?.mergeMethod === 'merge' ? 'merge' : 'squash';
  const workerIdentity = docsFastPath ? { ok: false, reason: 'docs-fast-path' } : await time('worker-identity', () => resolveDaemonWorkerIdentityForPr({
    repo: repoPath,
    prNumber,
    currentHeadSha: liveHead,
    currentBranch: liveRollup?.headRefName || candidate?.headRefName || candidate?.branch || '',
    hqRoot,
    rootDir,
    env,
    readBuildCompletionSignalForPrImpl,
    readHeadAttestationChainForPrImpl,
    dispatchSession,
    consumeHeadAttestations: cfg?.lha?.consumeAttestations === true,
    logger,
  }));
  // A clean review can use the ordinary lane only when worker identity also
  // resolves. Otherwise the operator label is still the merge accountability.
  if (snapshotOperatorOverride && !liveOperatorOverride && !workerIdentity.ok) {
    return NOT_TAKEN('operator-approval-no-longer-current');
  }
  // Deliverable 1 — operator-approval auto-close lane. When no hq-dispatched
  // worker identity resolves (un-attributed operator/agent infra-fix PRs), an
  // explicit, head-scoped operator label IS the accountability that stands in
  // for worker identity so the clean daemon merge can proceed under an
  // operator-accountable lease instead of parking `worker-identity-unresolved`.
  // The shared merge predicate accepts current-head operator approval for the
  // verdict and reviewed-head gates. Green checks, mergeability, and the exact
  // live merge head remain mandatory.
  // The label must be pinned to the EXACT head being merged (`liveHead`).
  let operatorMergeAccountability = null;
  let autonomousAccountabilitySubstituted = false;
  let autonomousAccountability = autonomousMergeAccountability;
  const kbPolicy = kbPolicyForRepo(repoPath, env);
  const kbMergeAccountability = async ({ workerIdentity: unresolved }) => {
    if (!kbPolicy || !isFullyCleanSettledReview(reviewState)
      || settledVerdict !== 'settled-success' || reviewedHead !== liveHead) return null;
    let committers;
    try {
      committers = await readUnconfirmedCommitters({ repo: repoPath, prNumber, headSha: liveHead, env, execFileImpl,
        execGhWithRetryImpl, signal });
    } catch (error) {
      signal?.throwIfAborted();
      logger?.warn?.(`[watcher] KB committer read unavailable for ${repoPath}#${prNumber}: ${error?.message || error}`);
      return null;
    }
    return { label: 'kb-repository-declaration', actor: 'kb-repos', headSha: liveHead,
      eventId: `kb-repos:${kbPolicy.hash.slice(0, 12)}:${liveHead}`, observedAt: new Date().toISOString(),
      reason: 'kb-repository-unconfirmed-committers',
      inputs: { kbRepository: repoPath, kbPolicyHash: kbPolicy.hash, reviewedHead: liveHead,
        review: { verdict: settledVerdict, blockingFindingCount: 0, nonBlockingFindingCount: 0 },
        workerIdentityReason: unresolved?.reason || 'worker-identity-unresolved',
        unconfirmedCommitters: committers } };
  };
  if (!workerIdentity.ok && !docsFastPath) {
    operatorMergeAccountability = resolveOperatorMergeAccountabilityImpl({
      operatorApprovalEvent,
      mergeAgentRequestEvent,
      mergeHeadSha: liveHead,
      operatorLogins: cfg?.operatorLogins,
      operatorLabelActorEnforcement: cfg?.operatorLabelActorEnforcement,
    });
    if (!operatorMergeAccountability) {
      // KBCLOSE-01: a knowledge-base repository may be opened without a
      // build-completion identity. Its committers are recorded as unconfirmed;
      // the exact-head clean review and live head stay mandatory.
      autonomousAccountability = autonomousMergeAccountability
        || await kbMergeAccountability({ workerIdentity });
      const autonomousHead = String(autonomousAccountability?.headSha || '').trim();
      const autonomousActor = String(autonomousAccountability?.actor || '').trim();
      const autonomousEventId = String(autonomousAccountability?.eventId || '').trim();
      const autonomousObservedAt = String(autonomousAccountability?.observedAt || '').trim();
      if (
        autonomousHead &&
        autonomousHead === liveHead &&
        autonomousActor &&
        autonomousEventId &&
        autonomousObservedAt
      ) {
        operatorMergeAccountability = {
          label: autonomousAccountability.label || 'autonomous-merge-accountability',
          actor: autonomousActor,
          eventId: autonomousEventId,
          observedAt: autonomousObservedAt,
          headSha: autonomousHead,
          reason: autonomousAccountability.reason || 'autonomous-merge-accountability',
          inputs: autonomousAccountability.inputs || null,
        };
      }
    }
    if (!operatorMergeAccountability) {
      if (!operatorMergeAccountability) return {
        disposition: DAEMON_MERGE_DISPOSITION.FAILED_CLOSED,
        reason: 'worker-identity-unresolved',
        merged: false,
        attempts: 0,
        leaseAcquired: false,
        auditWritten: false,
        reasons: [workerIdentity.reason || 'worker-identity-unresolved'],
        workerIdentity,
      };
    }
    autonomousAccountabilitySubstituted = Boolean(
      autonomousAccountability
      && operatorMergeAccountability?.label === (autonomousAccountability.label || null)
    );
    const accountabilityEvent = autonomousAccountabilitySubstituted
        ? 'ama.daemon_clean_merge.autonomous_accountability_substituted'
        : 'ama.daemon_clean_merge.operator_accountability_substituted';
    logger?.log?.(JSON.stringify({
      schemaVersion: 1,
      event: accountabilityEvent,
      repo: repoPath,
      pr: prNumber,
      headSha: liveHead,
      label: operatorMergeAccountability.label,
      actor: operatorMergeAccountability.actor,
      eventId: operatorMergeAccountability.eventId,
      accountabilityReason: operatorMergeAccountability.reason || null,
      workerIdentityReason: workerIdentity.reason || 'worker-identity-unresolved',
    }));
    if (autonomousAccountabilitySubstituted) {
      logger?.warn?.(
        `[watcher] AMA daemon clean-merge: worker identity unresolved for ${repoPath}#${prNumber}` +
          `@${String(liveHead).slice(0, 12)} (${workerIdentity.reason || 'worker-identity-unresolved'}) ` +
          `but autonomous accountability '${operatorMergeAccountability.label}' approved this exact head — ` +
          `substituting it for the clean daemon merge under lease`,
      );
    } else {
      logger?.warn?.(
        `[watcher] AMA daemon clean-merge: worker identity unresolved for ${repoPath}#${prNumber}` +
          `@${String(liveHead).slice(0, 12)} (${workerIdentity.reason || 'worker-identity-unresolved'}) ` +
          `but operator '${operatorMergeAccountability.actor}' applied '${operatorMergeAccountability.label}' ` +
          `at this exact head — substituting operator accountability for the clean daemon merge under lease`,
      );
    }
  }
  // HAM / non-blocking head-closer certifications merge the audit-checked
  // snapshot head. The autonomous clean closer lane is proven against the
  // refreshed live head above, after the same head-moved guard has ruled out a
  // snapshot mismatch, so it must pass that proven closer head to the merge
  // executor rather than a HAM audit head that may be absent or stale.
  // Advisory mode (CIGUARDADV-01) cannot change the merge decision: the shared
  // predicate turns any cost evidence, including none, into an advisory that is
  // never recorded. Read and enforce using the same mode throughout the attempt.
  const costMode = ciCostMode() === 'blocking' || (env != null && ciCostMode(env) === 'blocking')
    ? 'blocking' : 'advisory';
  const readCiCost = async (headSha) => {
    if (costMode !== 'blocking') return undefined;
    // The immutable read owns its lifetime; the merge keeps the tick deadline.
    const evidence = await time('ci-cost', () => fetchCiCostImpl({ repo: repoPath, prNumber, headSha, rootDir,
      get: createHistoryReader({ execGhWithRetryImpl, execFileImpl, env }),
    }));
    signal?.throwIfAborted();
    return evidence;
  };
  const ciCost = await readCiCost(liveHead);
  let ciMergePathPending = false;
  const bootstrapFor = async (rollup) => {
    // A KB repository has no CI by declaration; it never pages "repo has no CI".
    if (kbPolicy) return { mode: null };
    if (!(settledVerdict === 'settled-success' && isFullyCleanSettledReview(reviewState))
      || cfg?.autonomousMergeExecutionEnabled === false
      || String(rollup?.state || '').toUpperCase() !== 'OPEN') return { mode: null };
    try {
      return await time('ci-bootstrap', () => inspectCiBootstrapImpl({ rootDir, repo: repoPath, prNumber,
        headSha: rollup?.headSha || rollup?.headRefOid, baseBranch: base,
        rollup: resolveRollupRequiredChecks(rollup), ownContext: requiredGateContext,
        requiredContexts: resolveRequiredCheckContextsFromCfg(cfg, { repository: repoPath }), execFileImpl, env, signal }));
    } catch (error) {
      signal?.throwIfAborted();
      logger?.warn?.(`[watcher] CI bootstrap unavailable for ${repoPath}#${prNumber}: ${error.message}`);
      return { mode: null };
    }
  };
  const ciBootstrap = await bootstrapFor(liveRollup);
  const checkSummary = summarizeExternalChecks(resolveRollupRequiredChecks(liveRollup), { cfg, env });
  let recoveringCancelled = false;
  if (cfg?.autonomousMergeExecutionEnabled !== false
    && settledVerdict === 'settled-success' && reviewAllowed
    && String(liveRollup?.state || '').toUpperCase() === 'OPEN') {
    try {
      recoveringCancelled = await recoverCancelledChecksImpl({ rootDir, repo: repoPath, prNumber, headSha: liveHead,
        ...checkSummary, execFileImpl, env, signal });
    } catch (error) {
      signal?.throwIfAborted();
      logger?.warn?.(`[watcher] CI recovery unavailable for ${repoPath}#${prNumber}: ${error.message}`);
    }
  }
  const mergePathPendingFor = (rollup) => {
    const head = rollup?.headSha || rollup?.headRefOid;
    const checks = resolveRollupRequiredChecks(rollup);
    const summary = summarizeExternalChecks(checks, { cfg, env });
    return head === liveHead && liveHead === validatedHead
      && String(rollup?.mergeable).toUpperCase() === 'MERGEABLE'
      && summary.pendingChecks.length === 0
      && ((ciBootstrap.noCi === true && emptyExternalRollup(checks, requiredGateContext))
        || (recoveringCancelled && summary.failedChecks.every(check => check.state === 'CANCELLED')));
  };
  ciMergePathPending = mergePathPendingFor(liveRollup);
  // The in-lease read must confirm any approval used by this attempt.
  const operatorOverrideUsed = liveOperatorOverride &&
    (!ordinaryReviewAllowed || !workerIdentity.ok);
  const overrideApproval = operatorOverrideUsed ? {
    label: OPERATOR_APPROVED_LABEL,
    actor: operatorApprovedEvidence.actor,
    eventId: operatorApprovedEvidence.eventId,
    observedAt: operatorApprovedEvidence.observedAt,
    headSha: liveHead,
  } : null;
  if ((!strictMode || !strictFindings) && reviewState?.nonBlockingFindingCount > 0
    && (!docsFastPath || reviewState?.headSha === liveHead)) {
    try {
      // ADVISORYSETTLE-04: the capture's head and version are the captured pass on the reviewed head,
      // derived once and only now, after the gate verified the verdict and blockers from the review
      // body it carries (`settledReview.reviewBody`), never from the review-state evidence fields.
      captureReadyFindings({ rootDir, repo: repoPath, prNumber, count: reviewState.nonBlockingFindingCount,
        ...resolveFindingsCaptureIdentity({ rootDir, repo: repoPath, prNumber, headSha: reviewState.headSha,
          verifiedBody: gateSnapshot?.settledReview?.reviewBody }) });
    } catch (error) {
      logger?.warn?.(`[findings-backlog] capture deferred: ${error.message}`);
      return { disposition: DAEMON_MERGE_DISPOSITION.DEFERRED, reason: 'findings-capture-pending',
        merged: false, skipMergeAgent: true, recoveryWait: true, retryAfterMs: 30_000 };
    }
  }
  const readOperatorReview = async rollup => {
    if (String(rollup?.state).toUpperCase() !== 'OPEN' || !rollup.reviews?.length) return null;
    try {
      return await time('operator-review', () => standingOperatorReviewProof({ reviews: rollup.reviews, headSha: rollup.headSha || rollup.headRefOid,
        operatorLogins: cfg?.operatorLogins, repo: repoPath,
        get: createHistoryReader({ execGhWithRetryImpl, execFileImpl, env, signal }) }));
    } catch {
      return { ok: false, reason: 'terminal-review-evidence-unavailable' };
    }
  };
  const initialGate = {
    terminalReviewProof: await readOperatorReview(liveRollup),
    requiredCheckContexts: resolveRequiredCheckContextsFromCfg(cfg, { repository: repoPath }),
    docsFastPath,
    ciRecoveryPending: ciMergePathPending,
    ciCost,
    ciCostMode: costMode,
    strictNonBlockingRemediation: strictFindings,
    candidateHead: liveHead,
    requiredChecks: ciBootstrap.mode === 'no-ci-bootstrap' ? true : resolveRollupRequiredChecks(liveRollup)
      ?? (Array.isArray(candidate?.statusCheckRollup) ? candidate.statusCheckRollup : []),
    mergeable: liveRollup?.mergeable ?? mergeabilityForGate?.mergeable,
    mergeStateStatus: liveRollup?.mergeStateStatus ?? mergeabilityForGate?.mergeStateStatus,
    prState: String(liveRollup?.state || candidate?.prState || 'open').toUpperCase(),
    isDraft: liveRollup?.isDraft === true || candidate?.isDraft === true,
    branchProtectionRequiredContexts,
    labels: liveRollup?.labels,
  };
  reportGateSnapshot(initialGate);
  let clickBaseHold;
  const daemonResult = await attemptDaemonCleanMergeImpl({
    signal,
    execFileImpl,
    canStartMissingWorkflowsImpl: async () => !stopHold() && !(await guardStackedBaseImpl({
      rootDir, repo: repoPath, prNumber, execFileImpl, signal, logger,
    })),
    disabledRepositories: cfg?.disabledRepositories,
    rootDir,
    getNextAction,
    onGateEvidenceImpl: reportGateSnapshot,
    onEligibleImpl: ({ headSha }) => observeClosureLag({ rootDir, repo: repoPath, prNumber,
      headSha, open: initialGate.prState === 'OPEN', observedAt: closureLagObservedAt,
      eligible: true, sloMs: cfg.closureLagSloMs, logger }),
    repo: repoPath,
    prNumber,
    base,
    validatedHead,
    verdict: settledVerdict,
    operatorApprovedEvidence,
    operatorLogins: cfg?.operatorLogins,
    operatorLabelActorEnforcement: daemonOperatorActorEnforcement,
    docsFastPath,
    reviewState: {
      headSha: reviewedHead,
      blockingFindingCount: reviewState?.blockingFindingCount,
      blockingFindingState: reviewState?.blockingFindingState,
      nonBlockingFindingCount: reviewState?.nonBlockingFindingCount,
      nonBlockingFindingState: reviewState?.nonBlockingFindingState,
    },
    branchProtectionRequired,
    noCiRepositories: kbPolicy ? [...(cfg?.noCiRepositories || []), repoPath] : cfg?.noCiRepositories,
    requiredGateContext,
    branchProtectionRequiredContexts,
    requiredCheckContexts: docsFastPath
      ? [...new Set([...resolveRequiredCheckContextsFromCfg(cfg, { repository: repoPath }), ...branchProtectionRequiredContexts])]
      : resolveRequiredCheckContextsFromCfg(cfg, { repository: repoPath }),
    dispatchCheckContexts: resolveRequiredCheckContextsFromCfg(cfg, { repository: repoPath }),
    // Initial (pre-lease) GitHub gate snapshot from the live fetch this tick.
    liveGate: initialGate,
    mergeMethod,
    hqRoot,
    auditMetadata: {
      ciMode: ciBootstrap.mode || 'github-checks',
      ...(docsFastPath ? { docsFastPath } : {}),
      reviewer: reviewStateRow?.reviewer || '',
      riskClass: reviewState?.riskClass || 'unknown',
      // Name the authority that cleared the review gate in the audit doc.
      ...(docsFastPath ? { closureAuthority: 'docs-fast-path' } : operatorOverrideUsed
        ? { closureAuthority: 'daemon-operator-approved-override' }
        : {}),
      // Record which accountability authorized the merge: hq-dispatched worker
      // identity (the normal path) or an explicit head-scoped operator label
      // (Deliverable 1 substitution). The audit doc thus always names WHO the
      // merge authority rests on.
      mergeAccountability: docsFastPath ? 'docs-fast-path' : operatorOverrideUsed
        ? 'operator-approval'
        : workerIdentity.ok
            ? 'worker-identity'
            : autonomousAccountabilitySubstituted
              ? 'autonomous-accountability'
              : 'operator-approval',
      ...(overrideApproval
        ? { operatorApproval: overrideApproval }
        : operatorMergeAccountability
          && !autonomousAccountabilitySubstituted
          ? { operatorApproval: operatorMergeAccountability }
          : {}),
      ...(autonomousAccountabilitySubstituted
        ? { autonomousMergeAccountability: operatorMergeAccountability }
        : {}),
    },
    workerIdentity,
    flags: {
      autonomousMergeExecutionEnabled: cfg?.autonomousMergeExecutionEnabled !== false,
      strictMode,
      mergeCapabilityEnforcement: cfg?.mergeCapabilityEnforcement || 'observe',
    },
    mergeCapabilityEnforcement: cfg?.mergeCapabilityEnforcement || 'observe',
    mergeEnv: env,
    prTitle: String(liveRollup?.title || candidate?.title || ''),
    prBody: String(liveRollup?.body ?? candidate?.body ?? candidate?.prBody ?? ''),
    fetchProtectivePredecessorStateImpl: async ({ prNumber: protectorPrNumber }) => {
      try {
        const { stdout } = await execGhWithRetryImpl({
          execFileImpl,
          args: [
            'pr',
            'view',
            String(protectorPrNumber),
            '--repo',
            repoPath,
            '--json',
            'state',
          ],
          env,
          timeoutMs: loadAwareTimeoutMs(30_000),
          log: logger,
        });
        const protector = JSON.parse(String(stdout || '{}'));
        const state = String(protector?.state || '').trim().toUpperCase();
        if (!state) {
          throw protectivePredecessorStateError(
            'protective-predecessor-state-unreadable',
            new Error(`protector #${protectorPrNumber} state missing`),
          );
        }
        return {
          state,
          prState: state,
          isOpen: state === 'OPEN',
        };
      } catch (err) {
        if (err?.protectivePredecessorReason) throw err;
        throw protectivePredecessorStateError(
          isGhPrNotFoundError(err)
            ? 'protective-predecessor-not-found'
            : 'protective-predecessor-state-unreadable',
          err,
        );
      }
    },
    emitFindingImpl: emitProtectivePredecessorFindingImpl,
    dismissStaleRequestChangesImpl: !docsFastPath && dismissStaleRequestChangesOnResolved !== false
      ? async () => dismissStandingChangesRequestedReviewsForHead(execFileImpl, repoPath, prNumber, validatedHead, {
          authoritativeReviewerLogins,
          message:
            `AMA merge authority is dismissing stale Request changes on ${validatedHead}: ` +
            `review findings were remediated/resolved before merge.`,
          env,
        })
      : null,
    verifyNoCiConfiguredImpl: ({ head }) => verifyNoCiConfigured({
      repo: repoPath, base, head, logger, scanConfigFiles: !kbPolicy,
      get: async (path, { paginate = false } = {}) => {
        const { stdout } = await execGhWithRetryImpl({ execFileImpl,
          args: ['api', path, ...(paginate ? ['--paginate', '--slurp'] : [])],
          timeoutMs: loadAwareTimeoutMs(15000), retries: 0, env, signal });
        return JSON.parse(stdout);
      },
    }),
    beforeMergeImpl: docsFastPath ? async ({ liveGate }) => {
      await emitDocsFastPathAttestationImpl({ hqRoot, repo: repoPath, prNumber, headSha: validatedHead,
        baseSha: liveGate.docsFastPath.baseSha, execFileImpl, env, log: logger });
    } : null,
    // Re-read the LIVE head + gate before each merge attempt (retry included).
    fetchLiveGateImpl: async ({ verifyMerge = false } = {}) => {
      const rollup = await time(verifyMerge ? 'receipt-rollup' : 'in-lease-rollup',
        () => fetchRollupImpl(repoPath, prNumber, { execFileImpl })).catch(error => {
          reportGateSnapshot({ readError: true });
          throw error;
        });
      const state = String(rollup?.state || '');
      // The post-merge receipt verifies only live state and exact head.
      const freshDocs = !verifyMerge && docsFastPath ? await readDocsFastPathImpl({ repoPath, prNumber,
        subject: { headSha: validatedHead }, live: true, execFileImpl, env, execGhWithRetryImpl }) : null;
      const freshBootstrap = await bootstrapFor(rollup);
      ciMergePathPending = mergePathPendingFor(rollup);
      return reportGateSnapshot({
        terminalReviewProof: await readOperatorReview(rollup),
        requiredCheckContexts: resolveRequiredCheckContextsFromCfg(cfg, { repository: repoPath }),
        ciRecoveryPending: ciMergePathPending,
        // A moving base tip is normal: the reader reclassifies its immutable
        // base/head range. A retarget still invalidates the base-scoped lease.
        docsFastPath: freshDocs?.baseBranch === docsFastPath?.baseBranch ? freshDocs : null,
        ciCost: verifyMerge ? undefined : await readCiCost(rollup?.headSha || rollup?.headRefOid || ''),
        ciCostMode: costMode,
        strictNonBlockingRemediation: strictFindings,
        candidateHead: rollup?.headSha || rollup?.headRefOid || '',
        baseSha: rollup?.baseRefOid,
        requiredChecks: freshBootstrap.mode === 'no-ci-bootstrap' ? true : resolveRollupRequiredChecks(rollup) ?? [],
        mergeable: rollup?.mergeable,
        mergeStateStatus: rollup?.mergeStateStatus,
        prState: state,
        isDraft: rollup?.isDraft,
        merged: state.toUpperCase() === 'MERGED',
        branchProtectionRequiredContexts,
        labels: rollup?.labels,
      });
    },
    // Non-blocking single-shot acquire: contention defers this tick (the watcher
    // must not block its poll loop waiting on a lease).
    acquireLeaseImpl: () => time('lease-acquire', () => {
      signal?.throwIfAborted();
      const res = acquireDaemonMergeLease({
        acquireMergeLeaseImpl,
        onWaiterRegistered,
        pollIntervalMs,
        rootDir,
        repo: repoPath,
        base,
        holderPr: prNumber,
        holderHead: validatedHead,
        prBody: String(liveRollup?.body ?? candidate?.body ?? candidate?.prBody ?? candidate?.subject?.body ?? ''),
        holderPid: process.pid,
        holderHost: hostname(),
        now: new Date().toISOString(),
      });
      return { ...res, acquired: Boolean(res?.acquired) };
    }),
    releaseLeaseImpl: (lease, outcome) => {
      const released = releaseMergeLeaseImpl({
        rootDir,
        repo: lease.repo,
        base: lease.base,
        leaseId: lease.leaseId,
        holderPr: lease.holderPr,
        holderHead: lease.holderHead,
        acquiredAt: lease.acquiredAt,
        ...outcome,
        requeueDaemonWaiter: signal?.aborted !== true,
      });
      if (released?.requeuedWaiter) onWaiterRegistered?.(released.requeuedWaiter);
    },
    // Click the button: `gh pr merge --squash --match-head-commit <head>`.
    runMergeImpl: async ({ repo, prNumber: pr, head, mergeMethod: method, body, subject }) => {
      // Re-read the base at the click boundary; the poll snapshot may be stale.
      const baseHold = await guardStackedBaseImpl({ rootDir, repo, prNumber: pr,
        execFileImpl, signal, logger });
      if (baseHold) return { exitCode: 1, stderr: baseHold.reason, closureHold: baseHold };
      const hold = stopHold();
      if (hold) return { exitCode: 1, stderr: hold.reason, closureHold: hold };
      const methodFlag = method === 'merge' ? '--merge' : '--squash';
      let transportHold, transportInvoked = false;
      try {
        const { stdout, stderr } = await execGhWithRetryImpl({
          // The transport can retry internally; fence every actual subprocess.
          execFileImpl: async (...args) => {
            signal?.throwIfAborted();
            if (enforceBaseCurrency) {
              let live, readError = null;
              try {
                live = await readLivePullRequestIdentityImpl(repo, pr, {
                  execFileImpl, env, signal, timeoutMs: loadAwareTimeoutMs(5_000),
                });
              } catch (error) {
                signal?.throwIfAborted();
                readError = classifyReadError(error);
                logger?.warn?.(`[watcher] AMA daemon clean-merge base read failed for ${repo}#${pr}: readError=${readError} ${error.message}`);
              }
              clickBaseHold = baseRouteHold(live?.baseBranch, readError);
              if (clickBaseHold) {
                // Use the merge core's existing base safety hold for audit and
                // lease release, then expose the precise route failure below.
                transportHold = { reason: 'stacked-base-read-failed', needsOperator: false };
                throw new Error(transportHold.reason);
              }
            }
            transportHold = stopHold();
            if (transportHold) throw new Error(transportHold.reason);
            signal?.throwIfAborted();
            transportInvoked = true;
            return execDaemonMergeCommand(execFileImpl, ...args);
          },
          args: ['pr', 'merge', String(pr), '--repo', repo, methodFlag, '--match-head-commit', head, '--subject', subject, '--body', filterGitHubBody(body, { repo, reviewerHeadSha: head })],
          timeoutMs: loadAwareTimeoutMs(DAEMON_MERGE_SUBPROCESS_TIMEOUT_MS),
          // A silent interruption may have completed remotely. Let the merge
          // loop read the live PR before spending another attempt.
          retryDelayMs: (error, attempt) => !isDaemonMergeAbort(error) && !isSilentDaemonMergeInterruption(error)
            && isTransientGhError(error) ? 500 * (2 ** attempt) : null,
          signal,
        });
        return { exitCode: 0, stdout: String(stdout || ''), stderr: String(stderr || '') };
      } catch (err) {
        const hold = transportHold || stopHold();
        if (hold) return { exitCode: 1, stderr: hold.reason, closureHold: hold,
          ...(transportHold && !transportInvoked ? { mergeNotInvoked: true } : {}) };
        return daemonMergeFailure(err);
      }
    },
    logger,
  });
  if (daemonResult?.reason?.startsWith('fleet-stop-')) {
    return { ...daemonResult, disposition: DAEMON_MERGE_DISPOSITION.DEFERRED };
  }
  if (clickBaseHold && daemonResult?.reason === 'stacked-base-read-failed') {
    return { ...daemonResult, ...clickBaseHold,
      ...(daemonResult.mergeNotInvoked ? { manualCloseRequired: false } : {}) };
  }
  if (['stacked-base-merged', 'stacked-base-read-failed'].includes(daemonResult?.reason)) return daemonResult;
  if (operatorOverrideUsed && daemonResult?.disposition === DAEMON_MERGE_DISPOSITION.MERGED) {
    logger?.log?.(JSON.stringify({
      schemaVersion: 1,
      event: 'ama.daemon_clean_merge.operator_override_merge',
      repo: repoPath,
      pr: prNumber,
      headSha: liveHead,
      closureAuthority: 'daemon-operator-approved-override',
      ...overrideApproval,
    }));
  }
  return { ...daemonResult, ciMergePathPending };
}

// Internal helpers exposed for unit tests.
export const __testables__ = Object.freeze({
  resolveRollupRequiredChecks,
});
