import { recordHammerPhase } from './hammer-outcome.mjs';
import { appendAmaAuditAttempt, PUBLISHED_AWAITING_EXACT_HEAD_REVIEW, readAmaAuditEntry } from './audit.mjs';
import { reportHammerProgress } from './hammer-progress.mjs';
import { HAMMER_RETRYABLE_READ_OUTCOMES, hammerPhaseAttempt, hammerRedriveContinuation } from './hammer-phase-outcome.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic } from '../atomic-write.mjs';
import { resolveHammerAuditRoot } from '../hq-root.mjs';
import { BUILDER_OWNED_STOP_CODES, COMPANION_PR_MISSING, REWRITE_REQUIRES_NATIVE_PUBLICATION, UNREGISTERED_STOP_CODE, closerFaultRecovery, hammerStopOrigin, registeredHammerStopOrigin,
} from './hammer-stop-origin.mjs';
import { missingCompanionReference } from './companion-stop-wait.mjs';
import { builderHandoffEvidence, builderOwnedStopRecord } from './builder-owned-stop.mjs';
import { readLaunchWorldRefusal } from './closer-head-pin.mjs';
import { SOCKET_PATH_HARNESS_FAULT } from '../harness-fault.mjs';
import { HAMMER_WRITER_HOLD } from './hammer-writer-hold.mjs';

export class CloserCorrectionRequired extends Error {
  constructor(reason) {
    super(`Correct the closer's ${reason} once using the canonical helper usage, then retry; no edit or merge is authorized.`);
    this.code = 'HAM_CLOSER_CORRECTION_REQUIRED';
  }
}

export class RepairHandoffRefused extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

// CLOSERGATES-01: a merge conflict found at closure is repairable work, not a
// terminal outcome. Each conflicting head this run reaches is counted in its
// private run directory. The run may end on `rebase-conflict` only once it has
// repaired conflicts on CONFLICT_REPAIR_BUDGET heads; an unsafe resolution
// still stops at once under its own reason (`conflict-semantic-unsafe`).
export const REPAIRABLE_CONFLICT = 'rebase-conflict';
export const CONFLICT_REPAIR_BUDGET = 3;
export const CONFLICT_REPAIR_EXHAUSTED = 'conflict-repair-exhausted';
const conflictLedger = env => env.HAM_RUN_DIR ? join(env.HAM_RUN_DIR, 'conflict-repairs.json') : null;
function conflictedHeads(env) {
  const path = conflictLedger(env);
  if (!path) return null;
  try {
    const heads = JSON.parse(readFileSync(path, 'utf8')).heads;
    return Array.isArray(heads) ? heads.filter(head => typeof head === 'string') : [];
  } catch { return []; }
}
function noteConflictedHead(env, headSha) {
  const path = conflictLedger(env);
  const heads = conflictedHeads(env);
  if (!path || !headSha || heads.includes(headSha)) return;
  try { writeFileAtomic(path, `${JSON.stringify({ heads: [...heads, headSha] })}\n`, { mode: 0o600 }); }
  catch { /* An unrecorded head only delays exhaustion; it never ends the run. */ }
}
export class RepairableConflictError extends Error {
  constructor(heads) {
    super(`${REPAIRABLE_CONFLICT} is repairable, not terminal (${heads}/${CONFLICT_REPAIR_BUDGET} conflicting heads this run)`);
    this.code = 'HAM_REPAIRABLE_CONFLICT';
  }
}

// Failure recording must work before any GitHub read or merge-lease acquisition.
// Reasons are fixed codes, never transport output (which can contain secrets).
// The terminal-stop progress receipt is written only when the caller declares
// the run's final exit; helper failures the closer may still retry write none.
export function recordHammerEarlyFailure(reason, {
  env = process.env, headSha, baseSha, final = false, overloadEvidence, companionWait, validationFailure, builderHandoff,
} = {}) {
  if (!/^[a-z][a-z0-9:-]*$/.test(reason || '')) throw new TypeError('invalid hammer failure reason');
  // A later controller step must not terminalize with its previous phase's
  // success. The procedure exports a step identity before non-phase commands.
  if (['published', 'verified', 'ci-settled', 'ci-wait-not-needed'].includes(reason)) {
    const step = env.HAM_PROCEDURE_STEP;
    reason = /^[a-z][a-z0-9-]*$/.test(step || '') ? `${step}-failed` : 'procedure-step-failed';
  }
  const headFor = /^[a-f0-9]{40}$/i.test(headSha || '') ? headSha
    : env.HAM_TARGET_REMEDIATION_SHA || env.HAM_REVIEWED_SHA;
  if (reason === REPAIRABLE_CONFLICT) {
    noteConflictedHead(env, headFor);
    // A phase observation grants repair work, never a terminal audit.
    if (final !== true) return null;
    // A run without its private directory cannot count; keep the old rule.
    const heads = conflictedHeads(env);
    if (heads && heads.length < CONFLICT_REPAIR_BUDGET) throw new RepairableConflictError(heads.length);
    if (heads) reason = CONFLICT_REPAIR_EXHAUSTED;
  }
  const originalReason = reason;
  // MRQ-02: an unregistered code is an infrastructure stop under its own
  // durable code (never stop-reason-unregistered); hammerStopOrigin alerts.
  const unregistered = registeredHammerStopOrigin(reason) === null;
  const origin = hammerStopOrigin(reason);
  if (unregistered) reason = UNREGISTERED_STOP_CODE;
  const parts = reason.split(':');
  if (reason !== SOCKET_PATH_HARNESS_FAULT && (parts[0] !== 'history-read-failed' || parts[1] === 'transient')) {
    reason = origin === 'closer' && parts[0] === 'review-evidence-invalid' ? parts[1] : parts[0];
  }
  // CLOSERPROTECTED-01: a builder-owned stop records the repair it needs.
  const builderOwnedStop = BUILDER_OWNED_STOP_CODES.includes(reason);
  const builderEvidence = builderOwnedStop ? builderHandoffEvidence(builderHandoff) : null;
  const builderRecord = builderOwnedStop ? builderOwnedStopRecord(reason, builderEvidence) : null;
  const identity = {
    hqRoot: resolveHammerAuditRoot(env),
    repo: env.HAM_REPO,
    prNumber: Number(env.HAM_PR_NUMBER),
    headSha: headFor,
  };
  const rebaseRedrive = reason === 'needs-rebase-repair' && identity.hqRoot ? hammerRedriveContinuation(identity) : null;
  const recordPhaseAndFinal = (phaseReason = reason) => {
    try { recordHammerPhase(phaseReason, { env }); } catch { /* Diagnostic capture cannot block the original failure. */ }
    if (final === true && !HAMMER_RETRYABLE_READ_OUTCOMES.has(phaseReason)) reportHammerProgress('terminal-stop', { env, reason: phaseReason, final });
  };
  if ([HAMMER_WRITER_HOLD, 'merge-queue-pending'].includes(reason)) {
    // The phase's intent/deferral is durable. A wrapper exit cannot make an
    // unresolved GitHub write a terminal PR refusal or create another handoff.
    try { recordHammerPhase(reason, { env }); } catch { /* Diagnostic only. */ }
    return null;
  }
  const requireCorrection = () => {
    if (origin === 'closer' && final === true
      && closerFaultRecovery(reason, { env }) === 'correct') {
      // INCONCLUSIVERETRY-01b: if the closer ends before correcting, its
      // diagnostic last phase still names the fault, so the watcher owns a
      // retry instead of counting an unexplained exit. Grants no authority.
      try { recordHammerPhase(reason, { env }); } catch { /* Diagnostic only. */ }
      throw new CloserCorrectionRequired(reason);
    }
  };
  if (!identity.hqRoot || !identity.repo || !identity.prNumber || !identity.headSha
    || (reason === 'needs-rebase-repair' && !rebaseRedrive)) {
    requireCorrection();
    recordPhaseAndFinal();
    return null;
  }
  const launchRequestId = env.HQ_LAUNCH_REQUEST_ID || null;
  const companion = reason === COMPANION_PR_MISSING ? missingCompanionReference(companionWait) : null;
  let existing = readAmaAuditEntry(identity.hqRoot, identity.repo, identity.prNumber, identity.headSha);
  let prior = existing?.attempts?.findLast(attempt =>
    (launchRequestId ? attempt.launchRequestId === launchRequestId
      : !attempt.launchRequestId && attempt.attemptPhase === 'hammer-early-exit') &&
    ['succeeded', 'failed-without-merge', 'superseded', 'deferred', PUBLISHED_AWAITING_EXACT_HEAD_REVIEW].includes(attempt.outcome));
  // CLOSERHEADPIN-01: a world refusal this launch already recorded at another
  // head (the live head it refused, or its dispatch target) still wins over a
  // later generic stop. Otherwise a closing-status step failure keyed to the
  // pinned target became a closer deferral that outranked `head-changed`.
  if (!prior && launchRequestId && origin !== 'world') {
    const refusal = readLaunchWorldRefusal(identity.hqRoot, identity, launchRequestId);
    if (refusal && refusal.headSha !== identity.headSha) {
      existing = readAmaAuditEntry(identity.hqRoot, identity.repo, identity.prNumber, refusal.headSha);
      prior = refusal;
      // The run's terminal receipt names the refusal it ended on, not the
      // closing-status step that failed after it.
      reason = refusal.reason;
    }
  }
  // A world refusal wins over a later generic controller failure.
  if (!prior || prior.outcome === 'deferred') requireCorrection();
  // A later authoritative fence overrides an observation failure. Generic
  // wrapper exits still preserve the phase's original failure receipt.
  const authoritativeFence = origin === 'world';
  const companionEvidenceAdded = companion && prior?.reason === reason && !prior.companionWait;
  const validationEvidence = reason === 'validation-failed' ? validationFailure : null;
  const validationEvidenceAdded = validationEvidence && prior?.reason === reason && !prior.validationFailure;
  const builderEvidenceAdded = builderEvidence && BUILDER_OWNED_STOP_CODES.includes(prior?.reason) && !prior.missingEvidence;
  const latest = existing?.attempts?.at(-1);
  // Verify-head may record a gate cap while routing the head to local repair.
  const repairAfterGateCap = rebaseRedrive && prior && prior === latest
    && prior.attemptPhase === 'hammer-gate-attempt-cap' && prior.outcome === 'failed-without-merge';
  const priorRepairHandoff = attempt => attempt?.reason === 'needs-rebase-repair'
    && attempt.outcome === 'deferred' && attempt.launchRequestId === launchRequestId
    && attempt.continuation?.kind === rebaseRedrive.kind
    && attempt.continuation.owner === rebaseRedrive.owner
    && attempt.continuation.headSha === rebaseRedrive.headSha;
  const preservedRefusal = attempt => {
    if (attempt && attempt.launchRequestId === launchRequestId
      && attempt.outcome === 'failed-without-merge' && registeredHammerStopOrigin(attempt.reason) === 'world') {
      recordPhaseAndFinal(attempt.reason);
      throw new RepairHandoffRefused(attempt.reason);
    }
    return null;
  };
  if (prior && !companionEvidenceAdded && !validationEvidenceAdded && !builderEvidenceAdded && !repairAfterGateCap
    && !(authoritativeFence && prior.reason !== reason && prior.outcome === 'deferred' && HAMMER_RETRYABLE_READ_OUTCOMES.has(prior.reason))) {
    if (rebaseRedrive) return priorRepairHandoff(latest) ? existing : preservedRefusal(prior);
    // A publication refusal can follow an earlier terminal result in the same run.
    if (prior.outcome === 'failed-without-merge' && (final === true || reason === REWRITE_REQUIRES_NATIVE_PUBLICATION)) {
      recordPhaseAndFinal();
    }
    return existing;
  }
  if (!rebaseRedrive) recordPhaseAndFinal();
  const written = appendAmaAuditAttempt({
    ...identity,
    ...(rebaseRedrive ? { expectedLastAttemptNumber: latest?.attemptNumber ?? null } : {}),
    attempt: hammerPhaseAttempt({ outcome: 'failed-without-merge', reason, stopOrigin: origin, launchRequestId,
      ...(originalReason !== reason ? { reasonDetail: originalReason } : {}),
      ...(unregistered ? { originalReason } : {}),
      ...(companion ? { companionWait: companion } : {}),
      ...(validationEvidence ? { validationFailure: validationEvidence } : {}),
      ...(builderRecord ? builderRecord : {}),
      ...(reason === 'waiting-on-main' && /^[a-f0-9]{40}$/i.test(baseSha || '') ? { baselineFailureBase: baseSha } : {}),
      attemptPhase: 'hammer-early-exit', ...(overloadEvidence ? { overloadEvidence } : {}) },
    { headSha: identity.headSha }),
    metadata: { closureAuthority: 'ham-terminal-remediation', stopOrigin: origin },
  });
  if (written.skipped) {
    const current = written.doc?.attempts?.at(-1);
    return priorRepairHandoff(current) ? written : preservedRefusal(current);
  }
  if (rebaseRedrive) recordPhaseAndFinal('needs-rebase-repair');
  return written;
}

export function reportHammerEarlyFailure(reason, options) {
  // A managed helper attempt is provisional. Its parent publishes this reason
  // only after its bounded retry, so a recovered read cannot poison the audit.
  const failureFile = (options?.env || process.env).HAM_HELPER_FAILURE_FILE;
  if (failureFile && /^[a-z][a-z0-9:-]*$/.test(reason || '')) {
    try { writeFileSync(failureFile, reason, { mode: 0o600 }); } catch { /* Parent still stops. */ }
    return null;
  }
  try { return recordHammerEarlyFailure(reason, options); }
  catch (error) {
    if (error instanceof RepairableConflictError || error instanceof CloserCorrectionRequired) {
      process.stderr.write(`HAM: ${error.message}; not recorded as a stop\n`);
      return null;
    }
    // Preserve the original failure, but make an unavailable audit explicit.
    process.stderr.write('HAM terminal failure audit unavailable\n');
    return null;
  }
}
