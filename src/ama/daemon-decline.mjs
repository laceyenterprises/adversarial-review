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

// DAEMONLANEBUSY-01: another operation held the finalization lane when the
// daemon merge asked for it, so no merge predicate was evaluated. That is lane
// contention, not a decline of the PR. It is retried until the bounded lane wait
// (`outcome: 'lane-busy'`) has run out; only then does the ordinary refresh
// path own it.
export const LANE_BUSY_DECLINE_REASON = 'owner-operation-in-flight';

export function isLaneBusyDecline(execution) {
  return Boolean(execution) && execution.reason === LANE_BUSY_DECLINE_REASON
    && execution.permanent !== true && execution.outcome !== 'lane-busy'
    && execution.laneWaitExpired !== true;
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
