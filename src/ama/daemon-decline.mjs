// Scheduling only. Retry and transient declines clear on changed gate evidence.
export const TRANSIENT_GATE_READ_REASONS = new Set([
  'labels-unavailable', 'history-read-failed', 'ci-cost-read-failed',
  'ci-cost-check-failed', 'ci-cost-unauthorized', 'pr-mergeability-unknown',
]);
const TRANSIENT_REASONS = new Set([
  'lease-contended', 'lease-acquire-error', 'audit-init-failed', 'findings-capture-pending',
  'pending-required-checks', 'pending-mergeability', 'gate-read-failed',
  'live-head-refresh-failed', 'live-head-unresolved',
]);
const IDENTITY_READ_FAILURES = new Set([
  'head-attestation-chain-read-failed', 'build-completion-read-failed', 'identity-read-transient',
]);
export const NON_GATE_RETRY_LIMIT = 3;
export const TENURE_EVIDENCE_WAIT = 'tenure-evidence-unavailable';

export function isTenureEvidenceDecline(reason) {
  return typeof reason === 'string'
    && (reason === TENURE_EVIDENCE_WAIT || reason.startsWith(`${TENURE_EVIDENCE_WAIT}:`));
}

// The one list of base declines that happen before merge is invoked. The
// dependency-bot adjudicator imports it so both modules retry the same set.
export const PRE_MERGE_BASE_DECLINE_REASONS = new Set(['pr-base-moved', 'live-base-unresolved']);

export function isPreMergeBaseDecline(execution) {
  return execution?.mergeNotInvoked === true
    && PRE_MERGE_BASE_DECLINE_REASONS.has(execution.reason);
}

export function classifyDaemonDecline(execution) {
  if (!execution || execution.permanent === true) return null;
  const { reason, reasons = [] } = execution;
  const withinLimit = (Number(execution.nonGateRetries) || 0) < NON_GATE_RETRY_LIMIT;
  if (reason === 'owner-operation-in-flight' || (withinLimit && isPreMergeBaseDecline(execution))) return 'non-gate';
  if (!Array.isArray(reasons)) return null;
  if (reason === 'worker-identity-unresolved') {
    if (!reasons.length) return null;
    if (reasons.every(detail => detail === 'identity-read-transient') && withinLimit) return 'retry';
    if (reasons.every(detail => IDENTITY_READ_FAILURES.has(detail))) return 'transient';
    return withinLimit && reasons.every(detail => ['worker-observation-inconclusive', 'identity-read-transient'].includes(detail))
      ? 'non-gate' : null;
  }
  const gate = ['not-eligible', 'gate-not-eligible', 'gate-read-failed'].includes(reason);
  if ((TRANSIENT_REASONS.has(reason) || (gate && reasons.length)) && reasons.every(detail =>
    TRANSIENT_GATE_READ_REASONS.has(detail) || IDENTITY_READ_FAILURES.has(detail) || detail === 'ci-not-green'
    || (TRANSIENT_REASONS.has(reason) && TRANSIENT_REASONS.has(detail)))) {
    return reason === 'lease-contended' && withinLimit ? 'retry' : 'transient';
  }
  return null;
}

// INTERACTIVEPRIDENTITY-02: the identity read succeeded and found NO build
// identity for the PR (an authorized provenance read that returned no rows, or
// no produced head attestation at this exact head). That is a durable
// absence, not a transient read: no closer can create the missing identity, so
// it is never hammer-remediable. A failed or timed-out read is transient above.
// Rows that exist but are malformed, ambiguous, denied or unknown stay on their
// existing fail-closed path, and a worker launch on the same branch that does
// not prove the opener means the opener may be hidden, not absent.
const DURABLE_IDENTITY_ABSENCE_REASONS = new Set([
  'worker-observation-inconclusive', 'missing-produced-head-attestation',
]);

export function isDurableIdentityAbsence(execution) {
  if (!execution || execution.reason !== 'worker-identity-unresolved') return false;
  const details = execution.reasons;
  if (!Array.isArray(details) || !details.length) return false;
  return details.every(reason => DURABLE_IDENTITY_ABSENCE_REASONS.has(reason))
    && execution.workerIdentity?.launchProvenanceReason !== 'branch-provenance-does-not-prove-pr-opener';
}

const provenanceGrantNotices = new Set();

export function noticeDaemonProvenanceGrant(execution, repo, logger) {
  const scopeDenied = execution?.reason === `${TENURE_EVIDENCE_WAIT}:tenure-build-identity-scope-denied`
    || (execution?.reason === 'worker-identity-unresolved'
      && Array.isArray(execution.reasons) && execution.reasons.includes('worker-observation-scope-denied'));
  if (!scopeDenied || !logger?.warn) return;
  const key = repo.toLowerCase();
  if (provenanceGrantNotices.has(key)) return;
  provenanceGrantNotices.add(key);
  logger.warn(`[watcher] operator-action:grant-provenance-dispatch-read for ${repo}: `
    + `add ${repo} to provenance_repositories in dispatch_reads`);
}
