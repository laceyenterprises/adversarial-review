import { readPrTenure } from './pr-tenure.mjs';
import { queueAdmissionCallback } from './finalization/queue-closer.mjs';
import { routeFinalizationWriter } from './finalization/queue-routing-boundary.mjs';
import { captureReadyFindings } from './findings-backlog.mjs';
import { requiresNonBlockingRemediation } from './ama/effective-policy.mjs';
import { observeDaemonGate, observeDaemonResult } from './ama/closure-next-action.mjs';
import { readDocsFastPath } from './docs-only.mjs';
import { emitDocsFastPathAttestation } from './reviewed-attestation.mjs';
import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';
import { isGitHubRateLimitError, rateLimitErrorObservation } from './rate-limit-throttle.mjs';
import { guardStackedBase } from './ama/stacked-base.mjs';
import { resolveHqRoot } from './hq-root.mjs';
import { filterGitHubBody } from './github-outbound-body.mjs';
import {
  HAMMER_COMMENTS_CAPPED, hammerAttestationChain, hammerProvenanceCommentsCapped,
} from './ama/hammer-head-validation.mjs';
import { createReviewCurrencyReader } from './ama/review-currency.mjs';
import { closerReviewProof, readCloserReviewProof } from './ama/closer-review-proof.mjs';
import { createHistoryReader } from './ama/history-reader.mjs';
import { verifyNoCiConfigured } from './ama/no-ci-configured.mjs';
import { observeClosureLag } from './ama/closure-lag.mjs';
import { inspectCiBootstrap, recoverCancelledChecks, emptyExternalRollup } from './ci-recovery.mjs';
import { summarizeExternalChecks } from './remediation-ci-regression.mjs';
import { fetchPrimaryChange } from './ama/primary-change.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { hostname } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  attemptDaemonCleanMerge,
  DAEMON_MERGE_SUBPROCESS_TIMEOUT_MS,
  DAEMON_MERGE_DISPOSITION,
  isDaemonMergeReviewAllowed,
  isFullyCleanSettledReview,

  resolveDaemonMergeUncleanReason,
} from './ama/daemon-merge.mjs';
import { SETTLED_SUCCESS_VERDICTS, hasOperatorApprovedOverride } from './ama/eligibility.mjs';
import { appendAmaAuditAttempt, readAmaAuditEntry } from './ama/audit.mjs';
import { clobberGuardBlocks, evaluateMovedHeadClobberGuard } from './ama/clobber-guard.mjs';
import { getHeadCloserCommitSuppression } from './head-closer-commit-suppression.mjs';
import { acquireDaemonMergeLease, acquireMergeLease, releaseMergeLease, withDaemonMergeReservation } from './ama/merge-lease.mjs';
import {
  dismissStandingChangesRequestedReviewsForHead,
  fetchPullRequestRollup,
} from './github-api.mjs';
import { execGhWithRetry } from './gh-cli.mjs';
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
import { readReviewCarryForwardRecord } from './review-carry-forward.mjs';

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

export function resolveAutonomousCloserCommitAccountability({
  enabled = true,
  reviewedHeadSha,
  mergeHeadSha,
  suppression = null,
  workerIdentityReason = 'worker-identity-unresolved',
} = {}) {
  if (enabled === false) return null;
  const reviewedHead = String(reviewedHeadSha || '').trim();
  const mergeHead = String(mergeHeadSha || '').trim();
  if (!reviewedHead || !mergeHead || reviewedHead === mergeHead) return null;
  if (suppression?.suppressed !== true) return null;
  return {
    label: 'autonomous-closer-commit-clean',
    actor: 'merge-agent',
    eventId: `closer-commit-clean:${mergeHead}`,
    observedAt: new Date().toISOString(),
    headSha: mergeHead,
    reviewedHeadSha: reviewedHead,
    reason: suppression.reason || 'closer-commit-identity',
    matched: suppression.matched || null,
    workerIdentityReason,
  };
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
  signal = null,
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
function isHamTerminalRemediationValidatedAttempt(attempt, headSha) {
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
  return routeFinalizationWriter({ rootDir: args.rootDir || ROOT, cfg: args.cfg,
    lane: { repository: args.repoPath, base: args.candidate?.baseBranch }, kind: 'daemon',
    subject: { prNumber: args.prNumber, head: args.currentPrHeadSha || args.candidate?.headSha || null },
    queue: queueAdmissionCallback({ rootDir: args.rootDir || ROOT, prNumber: args.prNumber,
      head: args.currentPrHeadSha || args.candidate?.headSha, admit: args.queueAdmission }), legacy: () => runLegacyDaemonCleanMergeAttempt(args) });
}

function runLegacyDaemonCleanMergeAttempt(args = {}) {
  let shared = args.sharedNextAction;
  return withDaemonMergeReservation({ rootDir: args.rootDir || ROOT,
    repo: args.repoPath, base: args.candidate?.baseBranch, pr: args.prNumber,
    head: args.currentPrHeadSha || args.candidate?.headSha, signal: args.signal, logger: args.logger,
  }, async onWaiterRegistered => {
    const result = await runDaemonCleanMergeAttemptInner({ ...args,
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
  operatorApprovalEvent = null,
  mergeAgentRequestEvent = null,
  logger,
  execFileImpl = execFileAsync,
  execGhWithRetryImpl = execGhWithRetry,
  fetchPrimaryChangeImpl = fetchPrimaryChange,
  attemptDaemonCleanMergeImpl = attemptDaemonCleanMerge,
  fetchRollupImpl = fetchPullRequestRollup,
  readCloserReviewProofImpl = readCloserReviewProof,
  inspectCiBootstrapImpl = inspectCiBootstrap,
  recoverCancelledChecksImpl = recoverCancelledChecks,
  acquireMergeLeaseImpl = acquireMergeLease,
  releaseMergeLeaseImpl = releaseMergeLease,
  readBuildCompletionSignalForPrImpl,
  dispatchSession,
  readHeadAttestationChainForPrImpl = readHeadAttestationChainForPr,
  resolveOperatorMergeAccountabilityImpl = resolveOperatorMergeAccountability,
  autonomousMergeAccountability = null,
  readAmaAuditEntryImpl = readAmaAuditEntry,
  headHasValidatedHamTerminalRemediationImpl = headHasValidatedHamTerminalRemediation,
  resolveHeadCloserCommitSuppressionImpl = getHeadCloserCommitSuppression,
  resolveAutonomousCloserCommitAccountabilityImpl = resolveAutonomousCloserCommitAccountability,
  env = process.env,
  signal = null,
  onWaiterRegistered,
  authoritativeReviewerLogins = [],
  dismissStaleRequestChangesOnResolved = true,
  hamTerminalRemediationValidated = false,
  hamTerminalRemediationAudit = null,
  evaluateMovedHeadClobberGuardImpl = evaluateMovedHeadClobberGuard,
  appendAmaAuditAttemptImpl = appendAmaAuditAttempt,
  clobberGuardNowImpl = () => new Date().toISOString(),
  emitProtectivePredecessorFindingImpl = null,
  guardStackedBaseImpl = guardStackedBase,
  onGateSnapshot = null,
  getNextAction = () => null,
} = {}) {
  const closureLagObservedAt = Date.now();
  const reportGateSnapshot = gate => {
    onGateSnapshot?.(gate);
    return gate;
  };
  const base = candidate?.baseBranch;
  const validatedHead = docsFastPath?.headSha || gateSnapshot?.reviewedHeadSha || reviewState?.headSha || null;
  const strictMode = cfg?.strictMode !== false;
  const strictFindings = requiresNonBlockingRemediation(cfg);
  const findingsPolicy = { strictNonBlockingRemediation: strictFindings };
  const reviewAllowed = isDaemonMergeReviewAllowed(reviewState, findingsPolicy);
  const NOT_TAKEN = (reason, extra = {}) => ({ disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN, reason, ...extra });
  if (!docsFastPath && !strictFindings && reviewState?.nonBlockingFindingCount > 0
    && reviewState.headSha && validatedHead
    && reviewState.headSha.toLowerCase() !== validatedHead.toLowerCase()) {
    return NOT_TAKEN('non-blocking-findings-present');
  }
  try {
    if (await readPrTenure({ repo: repoPath, prNumber, rootDir, env })
      && (candidate?.headSha !== reviewState?.headSha
        || !reviewAllowed)) {
      return NOT_TAKEN('tenure-independent-review-required', { exactHeadReview: true });
    }
  } catch {
    return NOT_TAKEN('tenure-evidence-unavailable');
  }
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
  // EXCEPTION — the daemon HAM terminal-remediation re-merge. A findings-present
  // review whose CURRENT head an entitled hammer already remediated AND validated
  // under the merge lease (durable AMA audit marker), but could not land because
  // GitHub required checks had not gone green inside the hammer's bounded
  // remote-CI wait window. With no live worker left to retry, the remediated +
  // eligible PR would otherwise strand until an operator merges it (or the
  // per-head hammer retry cap re-dispatches a worker just to wait on CI again).
  // The daemon lands it here once CI settles — the "settled review + green +
  // mergeable, no live worker → daemon merges" path. `attemptDaemonCleanMerge`
  // still requires a clean strict-mode exact-head review and re-verifies green
  // CI + mergeable + head-match LIVE.
  //
  // `hamAuditHead` is the EXACT head the AMA audit marker is checked against, and
  // it is the only head this lane may ever merge. Keep it in a variable and pass
  // that same value on to `attemptDaemonCleanMerge` as `validatedHead`: reading
  // the freshly-fetched `liveHead` there instead would make the callee's
  // head-match assertion compare `liveHead` to itself, so a head that advanced
  // after this audit check would be merged unvalidated.
  const hamAuditHead = currentPrHeadSha || candidate?.headSha || null;
  const strictExactHead = strictMode && Boolean(hamAuditHead)
    && String(reviewState?.headSha || '').toLowerCase() === String(hamAuditHead).toLowerCase();
  let hamTerminalRemediationHead = false;
  // FIX (stale-review-head spin, #5053): a SECOND head-match certification for the
  // daemon re-merge lane. A settled-success (comment-only / approved) review whose
  // ONLY standing findings are non-blocking, and whose live head is the terminal
  // closer's OWN commit (proven via `getHeadCloserCommitSuppression` -- an external
  // push cannot forge the closer committer identity), self-certifies as a
  // merge-eligible head. This lets the daemon LAND the certified head inline (no
  // fresh hammer, no per-head retry-cap burn) instead of the closer re-dispatching
  // or spinning `not-eligible`. Blocking findings stay a HARD STOP: the guard
  // requires `resolveDaemonMergeUncleanReason` === 'non-blocking-findings-present'
  // (blocking count 0, known), and the daemon-merge Gate-1 bypass keyed on this
  // flag ALSO re-checks blocking==0 via strictNonBlockingRemediation:false, so a blocking finding or
  // an unknown classification is never merged over.
  let headCloserCertifiedNonBlocking = false;
  let cleanCloserCommitAccountability = null;
  let cleanCloserCommitSuppression = null;
  const operatorApprovedEvidence = !strictMode || isDaemonMergeReviewAllowed(reviewState, findingsPolicy)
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
  }, { headSha: hamAuditHead, labels: candidate?.labels });
  if (!docsFastPath && !snapshotOperatorOverride && !reviewAllowed) {
    const uncleanReason =
      resolveDaemonMergeUncleanReason(reviewState, findingsPolicy) || 'findings-unknown';
    // These proofs cannot clear strict exact-head findings in the executor.
    if (strictExactHead) return NOT_TAKEN(uncleanReason);
    hamTerminalRemediationHead =
      hamTerminalRemediationValidated === true ||
      headHasValidatedHamTerminalRemediationImpl({
        hqRoot,
        repo: repoPath,
        prNumber,
        headSha: hamAuditHead,
        readAmaAuditEntryImpl,
      });
    if (
      !hamTerminalRemediationHead &&
      uncleanReason === 'non-blocking-findings-present' &&
      SETTLED_SUCCESS_VERDICTS.has(gateSnapshot?.settledReview?.verdict) &&
      String(hamAuditHead || '').trim()
    ) {
      try {
        const suppression = await resolveHeadCloserCommitSuppressionImpl({
          repoPath,
          prNumber,
          headSha: hamAuditHead,
          logger,
        });
        headCloserCertifiedNonBlocking = suppression?.suppressed === true;
      } catch (err) {
        // Fail closed: an unresolved / errored proof never certifies. The lane
        // falls through to the capped hammer (never a park, never a merge).
        logger?.warn?.(
          `[watcher] AMA daemon head-closer self-cert proof failed for ` +
            `${repoPath}#${prNumber}@${String(hamAuditHead || '').slice(0, 12)}; ` +
            `not certifying: ${err?.message || err}`,
        );
      }
    }
    // Fail closed if NEITHER certification holds, or the marker resolved without a
    // concrete head to pin it to: this lane merges `hamAuditHead` verbatim, so an
    // empty one would have no validated head at all. Falls through to the capped
    // hammer, never a merge.
    if (
      (!hamTerminalRemediationHead && !headCloserCertifiedNonBlocking) ||
      !String(hamAuditHead || '').trim()
    ) {
      return NOT_TAKEN(uncleanReason);
    }
  }
  let liveRollup = null;
  try {
    liveRollup = await fetchRollupImpl(repoPath, prNumber, { execFileImpl });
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
  const snapshotHead = String(hamAuditHead || '').trim();
  const liveHead = String(liveRollup?.headSha || liveRollup?.headRefOid || '').trim();
  reportGateSnapshot({ candidateHead: liveHead, prState: liveRollup?.state,
    mergeable: liveRollup?.mergeable, mergeStateStatus: liveRollup?.mergeStateStatus,
    labels: liveRollup?.labels, requiredChecks: resolveRollupRequiredChecks(liveRollup),
    requiredCheckContexts: resolveRequiredCheckContextsFromCfg(cfg) });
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
  const liveOperatorOverride = hasOperatorApprovedOverride({
    operatorApprovedEvidence,
    operatorLogins: cfg?.operatorLogins,
    operatorLabelActorEnforcement: daemonOperatorActorEnforcement,
  }, { headSha: liveHead, labels: liveRollup?.labels });
  if (snapshotOperatorOverride && !liveOperatorOverride && !ordinaryReviewAllowed) {
    return NOT_TAKEN('operator-approval-no-longer-current');
  }
  // Commit authors/trailers are hints, never authority for a moved head.
  // An App-bound HAM validation or a complete App chain must carry the review.
  // REVIEWCARRY-01: a recorded generated-only carry-forward binds exactly this
  // reviewed/live pair; strict clean review, CI and mergeability still apply.
  const reviewCarryForward = !docsFastPath && validatedHead !== liveHead
    ? readReviewCarryForwardRecord(rootDir, { repo: repoPath, prNumber, reviewedHead: validatedHead, currentHead: liveHead })
    : null;
  let terminalCommentsCapped = false;
  const hasTerminalProvenance = async () => {
    terminalCommentsCapped = hammerProvenanceCommentsCapped(liveRollup?.comments, repoPath, prNumber);
    if (hammerAttestationChain(liveRollup?.comments, validatedHead, liveHead)) return true;
    if (!hamTerminalRemediationHead || snapshotHead !== liveHead) return false;
    const currency = createReviewCurrencyReader({ repo: repoPath, prNumber, rootDir, comments: liveRollup?.comments ?? [],
      get: createHistoryReader({ execGhWithRetryImpl, execFileImpl, env, signal }) });
    return (await currency(validatedHead, liveHead, { rebaseOnly: true })).proof === 'closer-rebase-provenance';
  };
  if (validatedHead !== liveHead && !liveOperatorOverride
    && hamTerminalRemediationValidated !== true && !reviewCarryForward
    && !await hasTerminalProvenance()) {
    return NOT_TAKEN('stale-head', {
      reasons: ['stale-head', ...(terminalCommentsCapped ? [HAMMER_COMMENTS_CAPPED] : [])], exactHeadReview: true,
    });
  }
  if (
    cfg?.autonomousCloserCommitCleanMergeEnabled !== false &&
    String(validatedHead || '').trim() &&
    String(validatedHead || '').trim() !== liveHead &&
    SETTLED_SUCCESS_VERDICTS.has(gateSnapshot?.settledReview?.verdict)
  ) {
    try {
      cleanCloserCommitSuppression = await resolveHeadCloserCommitSuppressionImpl({
        repoPath,
        prNumber,
        headSha: liveHead,
        logger,
      });
    } catch (err) {
      logger?.warn?.(
        `[watcher] AMA daemon clean closer-commit proof failed for ` +
          `${repoPath}#${prNumber}@${liveHead.slice(0, 12)}; ` +
          `not certifying stale clean review: ${err?.message || err}`,
      );
      cleanCloserCommitSuppression = null;
    }
  }
  // The MSM-02 predicate clears the verdict gate only for the normalized
  // `settled-success` token; a settled-success review verdict maps to it, and
  // anything else stays raw so the predicate refuses it.
  const settledVerdict = docsFastPath ? 'docs-fast-path' : SETTLED_SUCCESS_VERDICTS.has(gateSnapshot?.settledReview?.verdict)
    ? 'settled-success'
    : String(gateSnapshot?.settledReview?.verdict || '');
  const mergeMethod = cfg?.mergeMethod === 'merge' ? 'merge' : 'squash';
  const workerIdentity = docsFastPath ? { ok: false, reason: 'docs-fast-path' } : await resolveDaemonWorkerIdentityForPr({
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
  });
  // A clean review can use the ordinary lane only when worker identity also
  // resolves. Otherwise the operator label is still the merge accountability.
  if (snapshotOperatorOverride && !liveOperatorOverride && !workerIdentity.ok) {
    return NOT_TAKEN('operator-approval-no-longer-current');
  }
  cleanCloserCommitAccountability = resolveAutonomousCloserCommitAccountabilityImpl({
    enabled: cfg?.autonomousCloserCommitCleanMergeEnabled,
    reviewedHeadSha: validatedHead,
    mergeHeadSha: liveHead,
    suppression: cleanCloserCommitSuppression,
    workerIdentityReason: workerIdentity.reason || 'worker-identity-unresolved',
  });
  // Clobber guard — content preservation for a MOVED head. The closer-commit
  // certifications above authorize a live head that differs from the reviewed head
  // purely on committer IDENTITY (the live head is the closer's own commit). A
  // rebase/force-push that silently dropped a reviewed commit still carries the
  // closer's identity, so identity alone would land a head missing reviewed work
  // (the #5455-class clobber). Before taking that content-blind shortcut, verify no
  // reviewed patch-id was dropped between the reviewed head and the live head. The
  // HAM terminal-remediation lane is intentionally EXEMPT: an entitled hammer
  // already ran the exact-head battery, so its content change is test-validated and
  // a patch-id-drop check there would only false-positive legitimate remediation.
  const closerCommitMovedHeadCertification =
    !hamTerminalRemediationHead &&
    (headCloserCertifiedNonBlocking || Boolean(cleanCloserCommitAccountability)) &&
    Boolean(String(validatedHead || '').trim()) &&
    String(validatedHead || '').trim() !== liveHead;
  if (closerCommitMovedHeadCertification) {
    const clobberGuard = await evaluateMovedHeadClobberGuardImpl({
      repo: repoPath,
      reviewedHead: validatedHead,
      liveHead,
      env,
      configOptions: { topPath: hqRoot },
      logger,
      execGh: ({ args, timeoutMs }) =>
        execGhWithRetryImpl({ execFileImpl, args, env, timeoutMs }),
    });
    if (clobberGuardBlocks(clobberGuard)) {
      // Fail closed: decline the content-blind lane and fall through to the capped
      // hammer, which re-runs the exact-head battery (the authoritative validator).
      // This is never a hard merge-block; it just refuses the shortcut. A durable
      // audit records WHY, so an operator — and `priorDaemonPermanentFailure` — can
      // see the dropped-content signal.
      try {
        await appendAmaAuditAttemptImpl({
          hqRoot,
          repo: repoPath,
          prNumber,
          headSha: liveHead,
          attempt: {
            outcome: 'failed-without-merge',
            reason: clobberGuard.reason,
            permanent: false,
            clobberGuard: {
              status: clobberGuard.status,
              reviewedHead: validatedHead,
              liveHead,
              dropped: clobberGuard.dropped || [],
              droppedCount: clobberGuard.droppedCount || 0,
            },
            validatedHead,
          },
          now: clobberGuardNowImpl(),
        });
      } catch (auditErr) {
        logger?.warn?.(
          `[watcher] AMA daemon clobber-guard audit write failed for ${repoPath}#${prNumber}: ` +
            `${auditErr?.message || auditErr}`,
        );
      }
      logger?.warn?.(
        `[watcher] AMA daemon clobber-guard DECLINED content-blind closer-commit certification for ` +
          `${repoPath}#${prNumber}@${String(liveHead).slice(0, 12)} ` +
          `(reviewed ${String(validatedHead || '').slice(0, 12)}): ${clobberGuard.reason}` +
          `${clobberGuard.droppedCount ? ` dropped=${clobberGuard.droppedCount}` : ''}; ` +
          `falling through to capped hammer`,
      );
      return NOT_TAKEN(clobberGuard.reason);
    }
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
  if (!workerIdentity.ok && !docsFastPath) {
    operatorMergeAccountability = resolveOperatorMergeAccountabilityImpl({
      operatorApprovalEvent,
      mergeAgentRequestEvent,
      mergeHeadSha: liveHead,
      operatorLogins: cfg?.operatorLogins,
      operatorLabelActorEnforcement: cfg?.operatorLabelActorEnforcement,
    });
    if (cleanCloserCommitAccountability) {
      operatorMergeAccountability = cleanCloserCommitAccountability;
    }
    if (!operatorMergeAccountability) {
      const autonomousHead = String(autonomousMergeAccountability?.headSha || '').trim();
      const autonomousActor = String(autonomousMergeAccountability?.actor || '').trim();
      const autonomousEventId = String(autonomousMergeAccountability?.eventId || '').trim();
      const autonomousObservedAt = String(autonomousMergeAccountability?.observedAt || '').trim();
      if (
        autonomousHead &&
        autonomousHead === liveHead &&
        autonomousActor &&
        autonomousEventId &&
        autonomousObservedAt
      ) {
        operatorMergeAccountability = {
          label: autonomousMergeAccountability.label || 'autonomous-merge-accountability',
          actor: autonomousActor,
          eventId: autonomousEventId,
          observedAt: autonomousObservedAt,
          headSha: autonomousHead,
          reason: autonomousMergeAccountability.reason || 'autonomous-merge-accountability',
          inputs: autonomousMergeAccountability.inputs || null,
        };
      }
    }
    if (!operatorMergeAccountability) {
      if (hamTerminalRemediationHead || headCloserCertifiedNonBlocking) {
        // The HAM terminal-remediation audit / head-closer self-cert IS the merge
        // accountability, but the daemon re-merge is a best-effort shortcut — never
        // a NEW park path. If head provenance cannot resolve a worker identity this
        // tick, fall through to the existing capped hammer instead of failing closed.
        return NOT_TAKEN(
          hamTerminalRemediationHead
            ? 'ham-terminal-remediation-worker-identity-unresolved'
            : 'head-closer-certified-worker-identity-unresolved',
        );
      }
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
      autonomousMergeAccountability
      && operatorMergeAccountability?.label === (autonomousMergeAccountability.label || null)
    );
    const accountabilityEvent = cleanCloserCommitAccountability
      ? 'ama.daemon_clean_merge.autonomous_closer_commit_accountability_substituted'
      : autonomousAccountabilitySubstituted
        ? 'ama.daemon_clean_merge.autonomous_accountability_substituted'
        : 'ama.daemon_clean_merge.operator_accountability_substituted';
    logger?.log?.(JSON.stringify({
      schemaVersion: 1,
      event: accountabilityEvent,
      repo: repoPath,
      pr: prNumber,
      headSha: liveHead,
      reviewedHeadSha: cleanCloserCommitAccountability?.reviewedHeadSha || null,
      label: operatorMergeAccountability.label,
      actor: operatorMergeAccountability.actor,
      eventId: operatorMergeAccountability.eventId,
      accountabilityReason: operatorMergeAccountability.reason || null,
      workerIdentityReason: workerIdentity.reason || 'worker-identity-unresolved',
      autonomousCloserCommitClean: Boolean(cleanCloserCommitAccountability),
    }));
    if (cleanCloserCommitAccountability) {
      logger?.warn?.(
        `[watcher] AMA daemon clean-merge: worker identity unresolved for ${repoPath}#${prNumber}` +
          `@${String(liveHead).slice(0, 12)} (${workerIdentity.reason || 'worker-identity-unresolved'}) ` +
          `but the stale clean review head ${String(validatedHead || '').slice(0, 12)} advanced only via ` +
          `trusted closer commit identity — substituting merge-agent accountability for the clean daemon merge under lease`,
      );
    } else if (autonomousAccountabilitySubstituted) {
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
  const readPrimaryChange = async (headSha) => {
    // The immutable read owns its lifetime; the merge keeps the tick deadline.
    const evidence = await fetchPrimaryChangeImpl({ repo: repoPath, prNumber, headSha, rootDir,
      builderHead: workerIdentity.resolvedBy === 'head-attestation' ? null : workerIdentity.rowHeadSha,
      get: createHistoryReader({ execGhWithRetryImpl, execFileImpl, env }),
    });
    signal?.throwIfAborted();
    return evidence;
  };
  const primaryChange = await readPrimaryChange(liveHead);
  let ciMergePathPending = false;
  const bootstrapFor = async (rollup) => {
    if ((!(settledVerdict === 'settled-success' && isFullyCleanSettledReview(reviewState))
      && !hamTerminalRemediationHead)
      || cfg?.autonomousMergeExecutionEnabled === false
      || String(rollup?.state || '').toUpperCase() !== 'OPEN') return { mode: null };
    try {
      return await inspectCiBootstrapImpl({ rootDir, repo: repoPath, prNumber,
        headSha: rollup?.headSha || rollup?.headRefOid, baseBranch: base,
        rollup: resolveRollupRequiredChecks(rollup), ownContext: requiredGateContext,
        requiredContexts: resolveRequiredCheckContextsFromCfg(cfg), execFileImpl, env, signal });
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
    && ((settledVerdict === 'settled-success' && reviewAllowed)
      || hamTerminalRemediationHead)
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
  const certifiedNonCleanHead = hamTerminalRemediationHead || headCloserCertifiedNonBlocking;
  const autonomousCloserCommitCleanHead = Boolean(cleanCloserCommitAccountability);
  const daemonVerdict = hamTerminalRemediationHead
    ? 'ham_terminal_remediation_validated'
    : settledVerdict;
  // A clean verdict still needs approval when it is scoped to an older head.
  // Record that authority so the in-lease read must see the approval again.
  const operatorOverrideUsed = liveOperatorOverride &&
    (!ordinaryReviewAllowed || !workerIdentity.ok || validatedHead !== liveHead);
  const overrideApproval = operatorOverrideUsed ? {
    label: OPERATOR_APPROVED_LABEL,
    actor: operatorApprovedEvidence.actor,
    eventId: operatorApprovedEvidence.eventId,
    observedAt: operatorApprovedEvidence.observedAt,
    headSha: liveHead,
  } : null;
  const daemonValidatedHead = liveOperatorOverride
    ? liveHead
    : autonomousCloserCommitCleanHead
    ? liveHead
    : certifiedNonCleanHead
      ? hamAuditHead
      : reviewCarryForward
        ? liveHead
        : validatedHead;
  if (!strictFindings && reviewState?.nonBlockingFindingCount > 0
    && (!docsFastPath || reviewState?.headSha === liveHead)) {
    try {
      captureReadyFindings({ rootDir, repo: repoPath, prNumber, headSha: reviewState.headSha,
        version: reviewState.refusalReviewVersion || gateSnapshot?.settledReview?.evidenceVersion,
        count: reviewState.nonBlockingFindingCount });
    } catch (error) {
      logger?.warn?.(`[findings-backlog] capture deferred: ${error.message}`);
      return { disposition: DAEMON_MERGE_DISPOSITION.DEFERRED, reason: 'findings-capture-pending',
        merged: false, skipMergeAgent: true, recoveryWait: true, retryAfterMs: 30_000 };
    }
  }
  const terminalReviewHead = (hamTerminalRemediationHead || hamTerminalRemediationValidated) ? hamAuditHead : null;
  const readValidationCutoff = () => {
    if (hamTerminalRemediationAudit) return hamTerminalRemediationAudit.createdAt;
    try {
      const entry = readAmaAuditEntryImpl(hqRoot, repoPath, prNumber, terminalReviewHead);
      return entry?.attempts?.findLast(attempt => isHamTerminalRemediationValidatedAttempt(attempt, terminalReviewHead))
        ?.eligibilityTrace?.trace?.hamTerminalRemediation?.auditComment?.createdAt;
    } catch { /* No matching audit is unavailable proof. */ }
  };
  const readTerminalReviewProof = rollup => terminalReviewHead && String(rollup?.state).toUpperCase() === 'OPEN'
    ? closerReviewProof({ snapshot: rollup, repo: repoPath, prNumber, rootDir, headSha: terminalReviewHead,
      validatedAt: readValidationCutoff(), operatorLogins: cfg?.operatorLogins,
      get: createHistoryReader({ execFileImpl, env, signal }) }) : null;
  const initialGate = {
    terminalReviewProof: await readTerminalReviewProof(liveRollup),
    requiredCheckContexts: resolveRequiredCheckContextsFromCfg(cfg),
    docsFastPath,
    terminalReviewValidated: Boolean(terminalReviewHead && terminalReviewHead === liveHead),
    ciRecoveryPending: ciMergePathPending,
    primaryChange,
    requirePrimaryChange: true,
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
  const daemonResult = await attemptDaemonCleanMergeImpl({
    signal,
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
    validatedHead: daemonValidatedHead,
    verdict: daemonVerdict,
    operatorApprovedEvidence,
    operatorLogins: cfg?.operatorLogins,
    operatorLabelActorEnforcement: daemonOperatorActorEnforcement,
    allowHamTerminalRemediation: hamTerminalRemediationHead,
    allowHeadCloserCertifiedNonBlocking: headCloserCertifiedNonBlocking,
    docsFastPath,
    reviewState: {
      headSha: reviewState?.headSha,
      blockingFindingCount: reviewState?.blockingFindingCount,
      blockingFindingState: reviewState?.blockingFindingState,
      nonBlockingFindingCount: reviewState?.nonBlockingFindingCount,
      nonBlockingFindingState: reviewState?.nonBlockingFindingState,
    },
    branchProtectionRequired,
    noCiRepositories: cfg?.noCiRepositories,
    requiredGateContext,
    branchProtectionRequiredContexts,
    requiredCheckContexts: docsFastPath
      ? [...new Set([...resolveRequiredCheckContextsFromCfg(cfg), ...branchProtectionRequiredContexts])]
      : resolveRequiredCheckContextsFromCfg(cfg),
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
        : hamTerminalRemediationHead
          ? { closureAuthority: 'daemon-ham-terminal-remediation' }
        : autonomousCloserCommitCleanHead
          ? { closureAuthority: 'daemon-autonomous-closer-commit-clean' }
          : headCloserCertifiedNonBlocking
            ? { closureAuthority: 'daemon-head-closer-certified-non-blocking' }
            : reviewCarryForward
              ? { closureAuthority: 'daemon-review-carry-forward' }
              : {}),
      // Record which accountability authorized the merge: hq-dispatched worker
      // identity (the normal path) or an explicit head-scoped operator label
      // (Deliverable 1 substitution). The audit doc thus always names WHO the
      // merge authority rests on.
      mergeAccountability: docsFastPath ? 'docs-fast-path' : operatorOverrideUsed
        ? 'operator-approval'
        : cleanCloserCommitAccountability
          ? 'autonomous-closer-commit'
          : workerIdentity.ok
            ? 'worker-identity'
            : autonomousAccountabilitySubstituted
              ? 'autonomous-accountability'
              : 'operator-approval',
      ...(overrideApproval
        ? { operatorApproval: overrideApproval }
        : operatorMergeAccountability
          && !cleanCloserCommitAccountability
          && !autonomousAccountabilitySubstituted
          ? { operatorApproval: operatorMergeAccountability }
          : {}),
      ...(autonomousAccountabilitySubstituted
        ? { autonomousMergeAccountability: operatorMergeAccountability }
        : {}),
      ...(cleanCloserCommitAccountability
        ? {
            autonomousCloserCommitClean: {
              ...cleanCloserCommitAccountability,
              reviewedHeadSha: validatedHead,
              currentHeadSha: liveHead,
            },
          }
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
      ? async () => dismissStandingChangesRequestedReviewsForHead(execFileImpl, repoPath, prNumber, daemonValidatedHead, {
          authoritativeReviewerLogins,
          ...(terminalReviewHead ? { requireSupersededCommitId: daemonValidatedHead } : {}),
          message:
            `AMA merge authority is dismissing stale Request changes on ${daemonValidatedHead}: ` +
            `review findings were remediated/resolved before merge.`,
          env,
        })
      : null,
    verifyNoCiConfiguredImpl: ({ head }) => verifyNoCiConfigured({
      repo: repoPath, base, head, logger,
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
    fetchLiveGateImpl: async () => {
      const rollup = await fetchRollupImpl(repoPath, prNumber, { execFileImpl }).catch(error => {
        reportGateSnapshot({ readError: true });
        throw error;
      });
      const state = String(rollup?.state || '');
      const terminalReviewProof = await readTerminalReviewProof(rollup);
      const freshDocs = docsFastPath ? await readDocsFastPathImpl({ repoPath, prNumber,
        subject: { headSha: validatedHead }, live: true, execFileImpl, env, execGhWithRetryImpl }) : null;
      const freshBootstrap = await bootstrapFor(rollup);
      ciMergePathPending = mergePathPendingFor(rollup);
      return reportGateSnapshot({
        terminalReviewProof,
        requiredCheckContexts: resolveRequiredCheckContextsFromCfg(cfg),
        ciRecoveryPending: ciMergePathPending,
        terminalReviewValidated: Boolean(terminalReviewHead
          && terminalReviewHead === (rollup?.headSha || rollup?.headRefOid || '')),
        // A moving base tip is normal: the reader reclassifies its immutable
        // base/head range. A retarget still invalidates the base-scoped lease.
        docsFastPath: freshDocs?.baseBranch === docsFastPath?.baseBranch ? freshDocs : null,
        primaryChange: await readPrimaryChange(rollup?.headSha || rollup?.headRefOid || ''),
        requirePrimaryChange: true,
        strictNonBlockingRemediation: strictFindings,
        candidateHead: rollup?.headSha || rollup?.headRefOid || '',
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
    acquireLeaseImpl: () => {
      signal?.throwIfAborted();
      const res = acquireDaemonMergeLease({
        acquireMergeLeaseImpl,
        onWaiterRegistered,
        pollIntervalMs,
        rootDir,
        repo: repoPath,
        base,
        holderPr: prNumber,
        holderHead: daemonValidatedHead,
        prBody: String(liveRollup?.body ?? candidate?.body ?? candidate?.prBody ?? candidate?.subject?.body ?? ''),
        holderPid: process.pid,
        holderHost: hostname(),
        now: new Date().toISOString(),
      });
      return { ...res, acquired: Boolean(res?.acquired) };
    },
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
            transportHold = stopHold();
            if (transportHold) throw new Error(transportHold.reason);
            if (terminalReviewHead) {
              const proof = await readCloserReviewProofImpl({ repo, prNumber: pr, rootDir, headSha: head, env, signal,
                operatorLogins: cfg?.operatorLogins, validatedAt: readValidationCutoff() });
              if (!proof.ok) {
                transportHold = proof;
                throw new Error(proof.reason);
              }
              transportHold = stopHold();
              if (transportHold) throw new Error(transportHold.reason);
            }
            signal?.throwIfAborted();
            transportInvoked = true;
            return execFileImpl(...args);
          },
          args: ['pr', 'merge', String(pr), '--repo', repo, methodFlag, '--match-head-commit', head, '--subject', subject, '--body', filterGitHubBody(body, { repo, reviewerHeadSha: head })],
          timeoutMs: loadAwareTimeoutMs(DAEMON_MERGE_SUBPROCESS_TIMEOUT_MS),
        });
        return { exitCode: 0, stdout: String(stdout || ''), stderr: String(stderr || '') };
      } catch (err) {
        const hold = transportHold || stopHold();
        if (hold) return { exitCode: 1, stderr: hold.reason, closureHold: hold,
          ...(transportHold && !transportInvoked ? { mergeNotInvoked: true } : {}) };
        return {
          githubRateLimitKind: err?.githubRateLimitKind || rateLimitErrorObservation(err)?.kind,
          budgetDeferred: err?.budgetDeferred === true,
          exitCode: Number.isInteger(err?.code) ? err.code : 1,
          stdout: String(err?.stdout || ''),
          stderr: String(err?.stderr || err?.message || ''),
        };
      }
    },
    logger,
  });
  if (daemonResult?.reason?.startsWith('fleet-stop-')) {
    return { ...daemonResult, disposition: DAEMON_MERGE_DISPOSITION.DEFERRED };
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
