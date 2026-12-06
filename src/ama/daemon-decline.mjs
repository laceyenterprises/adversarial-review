// Scheduling classification only. Every new attempt still proves the live
// exact-head merge contract and acquires its lease. Unknown reasons fail closed.
const TRANSIENT_REASONS = new Set([
  'lease-contended', 'lease-acquire-error', 'audit-init-failed', 'findings-capture-pending',
  'pending-required-checks', 'pending-mergeability', 'gate-read-failed',
  'live-head-refresh-failed', 'live-head-unresolved',
]);
const TRANSIENT_DETAILS = new Set([
  'ci-not-green', 'pr-mergeability-unknown', 'labels-unavailable',
  'history-read-failed', 'ci-cost-read-failed',
  'ci-cost-check-failed', 'ci-cost-unauthorized',
  'head-attestation-chain-read-failed', 'build-completion-read-failed',
  'identity-read-transient',
]);

export function isTransientDaemonDecline(execution) {
  if (!execution || execution.permanent === true) return false;
  const details = execution.reasons || [];
  if (!Array.isArray(details)) return false;
  if (TRANSIENT_REASONS.has(execution.reason)) {
    return details.every(reason => TRANSIENT_REASONS.has(reason) || TRANSIENT_DETAILS.has(reason));
  }
  if (execution.reason === 'worker-identity-unresolved') {
    return details.length > 0 && details.every(reason => ['head-attestation-chain-read-failed',
      'build-completion-read-failed', 'identity-read-transient'].includes(reason));
  }
  return ['not-eligible', 'gate-not-eligible'].includes(execution.reason)
    && details.length > 0 && details.every(reason => TRANSIENT_DETAILS.has(reason));
}

export function isPreMergeBaseDecline(execution) {
  return execution?.mergeNotInvoked === true
    && ['pr-base-moved', 'live-base-unresolved'].includes(execution.reason);
}

// DAEMONLANEBUSY-01: lane contention, a base route deferral before any merge
// invocation, or an unreadable or not-yet-present build identity can retry
// without waiting for gate facts to change. The daemon re-proves every
// predicate on each attempt using the current route. Each retry
// is counted in `nonGateRetries`, and after NON_GATE_RETRY_LIMIT the decline
// takes the ordinary refresh, hammer-handoff and escalation paths. A lane wait
// that already ran out (`outcome: 'lane-busy'`) is not retried either.
export const NON_GATE_RETRY_LIMIT = 3;
const NON_GATE_IDENTITY_DETAILS = new Set(['worker-observation-inconclusive', 'identity-read-transient']);

export function isNonGateDecline(execution) {
  if (!execution || execution.permanent === true) return false;
  if ((Number(execution.nonGateRetries) || 0) >= NON_GATE_RETRY_LIMIT) return false;
  if (execution.reason === 'lease-contended') return true;
  if (isPreMergeBaseDecline(execution)) return true;
  if (execution.reason === 'owner-operation-in-flight') {
    return execution.outcome !== 'lane-busy' && execution.laneWaitExpired !== true;
  }
  const details = execution.reasons;
  return execution.reason === 'worker-identity-unresolved' && Array.isArray(details)
    && details.length > 0 && details.every(reason => NON_GATE_IDENTITY_DETAILS.has(reason));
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
  if (!Array.isArray(details) || !details.length || isTransientDaemonDecline(execution)) return false;
  return details.every(reason => DURABLE_IDENTITY_ABSENCE_REASONS.has(reason))
    && execution.workerIdentity?.launchProvenanceReason !== 'branch-provenance-does-not-prove-pr-opener';
}
