import { awaitedOperatorLabelsApplied, operatorLabelInputs } from './operator-label-inputs.mjs';
// Hammer lifetime cap — a hard, per-PR ceiling on hammer re-dispatch.
//
// Why this exists (confirmed incident, 2026-07-05):
//   The AMA closer re-dispatched a terminal-remediation *hammer* on the SAME
//   logical PR over and over — 189 hammer worker dispatches in one day, with
//   individual PRs hammered 5-10 times (#3116 ×10, #3120 ×7, #3137/#3124/#3114
//   ×5). Each hammer is a full codex worker doing terminal remediation, so the
//   loop burned the ENTIRE weekly Codex quota in a day. Root pattern: the hammer
//   remediates + moves the PR head but does NOT close → `stale-review-head` →
//   the watcher re-dispatches against the new head → repeat, unbounded.
//
// The existing per-head redispatch bound (AMA_CLOSER_REDISPATCH_BOUND) could not
// stop this: its dispatch record is keyed on the HEAD sha, so a hammer that moves
// the head creates a brand-new record with retryCount=0 — the hammer resets its
// own counter every loop. MSM-01 fixes the merge-itself behavior; this module is
// the independent safety cap so a future regression can never silently burn quota
// again.
//
// The fix: a per-PR attempt ledger keyed on `(repo, prNumber)` — NOT the head.
// The lifetime counter survives both the head churn a hammer causes and fresh
// adversarial-review resets. On the first tick after the configured lifetime
// ceiling is consumed, the closer stops, fails loud via an operator alert, and
// marks the PR suppressed so the watcher stops re-dispatching.

import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import fsExt from 'fs-ext';
import { randomUUID } from 'node:crypto';
import { validNoWorkVerdict } from '../execution-verdict.mjs';
import { join } from 'node:path';
import { hammerHeadOwnership } from '../hammer-head-ownership.mjs';
import { REVIEW_SERVICE_REVISION } from '../review-service-revision.mjs';

import { writeFileAtomic } from '../atomic-write.mjs';
import { PR_ROUND_KINDS, isVoidTerminalClass, readPrRoundLedger, recordPrRound, voidPrRound } from '../pr-round-ledger.mjs';
import { deferOverload } from '../overload-deferral.mjs';
import {
  DEFAULT_RISK_CLASS,
  DEFAULT_ROUND_BUDGET_BY_RISK,
  HAMMER_SERIES_RETRIES,
  HAMMER_SERIES_TOTAL_DISPATCHES,
  hammerLifetimeDispatchesFor,
} from '../kernel/convergence-budget.mjs';

// One retry: initial hammer + 1 re-dispatch. The cap is expressed as a total
// number of hammer dispatches allowed for a logical PR before suppression.
// Owned by `../kernel/convergence-budget.mjs` so the lifetime ceiling below can be
// floored against it without an import cycle.
export const HAMMER_RETRY_CAP_RETRIES = HAMMER_SERIES_RETRIES;
export const HAMMER_RETRY_CAP_TOTAL_DISPATCHES = HAMMER_SERIES_TOTAL_DISPATCHES; // 2

// The suppression state stamped on the ledger when the cap is exhausted. It is
// PR-scoped (anchored to the stable job key, not the churning head) so head churn
// the hammer itself causes cannot clear it — only a genuinely fresh review head
// (new job key) resets the series.
export const HAMMER_RETRY_CAP_SUPPRESSION_STATE = 'hammer-retry-cap-exhausted-needs-operator';
export const HAMMER_RETRY_CAP_EXHAUSTED_REASON = 'hammer-retry-cap-exhausted';

// Independent LIFETIME ceiling on total hammer dispatches for a logical PR,
// immune to the fresh-review (jobKey) reset. The per-series cap above resets
// whenever the reviewed head advances — but a hammer that remediates AND earns a
// fresh adversarial review on the head it moved advances the jobKey every cycle,
// resetting the series cap and re-firing unboundedly. Observed 2026-07-06: 4 HAM
// terminal remediations on PR #3200 in 12 minutes, each on a new gemini-reviewed
// head, because the PR could not reach green CI (oss-readiness line-pinning) so
// the AMA merge gate never passed. This ceiling counts total hammer dispatches
// for the PR across ALL series and NEVER resets on a jobKey change, so the loop
// is bounded regardless of review-head churn. Set above the per-series cap so a
// legitimate fresh-review-then-remediate cycle still has room before it trips.
// DERIVED: one full budget of retries on top of one full budget of rounds. At
// the default table this is 6 — the value this constant used to hardcode — and
// it rises automatically when an operator raises the round budget, so the
// "set above the per-series cap" intent above stays true instead of silently
// becoming false the moment the budget moves.
export const HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES = hammerLifetimeDispatchesFor(
  DEFAULT_ROUND_BUDGET_BY_RISK[DEFAULT_RISK_CLASS],
);
export const HAMMER_RETRY_CAP_LIFETIME_SUPPRESSION_STATE = 'hammer-lifetime-ceiling-reached-needs-operator';
export const HAMMER_RETRY_CAP_LIFETIME_EXHAUSTED_REASON = 'hammer-lifetime-ceiling-reached';
export const HAMMER_TARGET_REDRIVE_CAP_SUPPRESSION_STATE = 'hammer-target-redrive-cap-exhausted-needs-operator';
export const HAMMER_TARGET_REDRIVE_CAP_EXHAUSTED_REASON = 'hammer-target-redrive-cap-exhausted';

// HAMBG-02: a hammer that exited `succeeded` without closing its PR never ran
// its close, so re-arming it should not spend the series' one real retry. The
// charged attempt is handed back and `retryable` counts it. The shape follows
// HAMGATE-01's merge-gate refund (#1165), but the two are separate: that one
// lives in the base-branch gate-attempt records under data/merge-leases/ with
// its own `retryable`, and neither budget draws on the other. Only this many exits per series are refunded;
// after that an exit stays charged and the normal cap suppresses and alerts.
// Legacy exit-only refunds leave lifetime charges intact, so that ceiling bounds
// every PR. CLOSERREUSE-01 refunds a hammer that died of an infrastructure
// cause without pushing from this same budget (src/ama/dead-hammer-rearm.mjs):
// one refund per series, whichever way the hammer ended.
export const HAMMER_EXITED_WITHOUT_CLOSE_RETRY_BUDGET = 1;

const HAMMER_RETRY_CAP_SCHEMA_VERSION = 3;

function hammerRetryCapDir(rootDir) {
  return join(rootDir, 'data', 'follow-up-jobs', 'hammer-retry-cap');
}

function sanitizePathSegment(value) {
  return String(value ?? '').replace(/[^A-Za-z0-9._-]/g, '-');
}

export function hammerRetryCapFilePath(rootDir, { repo, prNumber } = {}) {
  const safeRepo = sanitizePathSegment(String(repo ?? '').replace(/\//g, '__'));
  // NOTE: intentionally NOT keyed on head sha — this is the per-PR ledger that
  // must survive the head moves a hammer causes.
  return join(hammerRetryCapDir(rootDir), `${safeRepo}-pr-${Number(prNumber)}.json`);
}

// A synthetic ledger returned when the on-disk ledger exists but cannot be read
// or parsed. It fails CLOSED: `suppressed: true` + `attemptCount` at the cap makes
// `evaluateHammerRetryCap` report `capExhausted` (and, with no `alertedAt`, still
// pages the operator) so a corrupt/truncated file surfaces loudly instead of
// silently resetting the count to 0 and re-arming the quota-burning loop. `jobKey`
// is intentionally null so a genuinely fresh review head can still reset the series
// once the operator repairs or clears the file.
function corruptLedgerSentinel(reason) {
  return Object.freeze({
    __corrupt: true,
    corruptReason: reason,
    suppressed: true,
    attemptCount: HAMMER_RETRY_CAP_TOTAL_DISPATCHES,
    // Fail closed on the lifetime ceiling too: a jobKey change must not let a
    // corrupt ledger re-arm the loop. `lifetimeSuppressed` is immune to the
    // fresh-review reset, so a corrupt file stays suppressed until an operator
    // repairs or clears it.
    lifetimeSuppressed: true,
    lifetimeAttemptCount: HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES,
    jobKey: null,
  });
}

export function readHammerRetryCapLedger(rootDir, identity, { logger = console } = {}) {
  const filePath = hammerRetryCapFilePath(rootDir, identity);
  let raw;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (err) {
    // Genuinely-absent ledger is the expected first-time path — treat as no prior
    // attempts (count starts at 0). Any OTHER read failure (permissions, I/O) is
    // NOT confirmation of "no prior attempts", so fail closed to protect quota.
    if (err && err.code === 'ENOENT') return null;
    logger?.warn?.(
      `[hammer-retry-cap] failed to read ledger ${filePath} (${err?.code || err?.message || 'unknown'}); `
        + 'failing closed (treating as cap-exhausted) to protect quota',
    );
    return corruptLedgerSentinel(`read:${err?.code || 'error'}`);
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    // The file exists but is corrupt/truncated. Do NOT conflate this with a fresh
    // PR — that would silently bypass the cap. Fail closed + surface it loudly.
    logger?.warn?.(
      `[hammer-retry-cap] ledger ${filePath} is corrupt (${err?.message || 'parse error'}); `
        + 'failing closed (treating as cap-exhausted) to protect quota — operator must repair or clear it',
    );
    return corruptLedgerSentinel('parse');
  }
}

function writeHammerRetryCapLedger(rootDir, identity, doc) {
  mkdirSync(hammerRetryCapDir(rootDir), { recursive: true });
  const filePath = hammerRetryCapFilePath(rootDir, identity);
  const content = `${JSON.stringify(doc, null, 2)}\n`;
  writeFileAtomic(filePath, content);
  if (readFileSync(filePath, 'utf8') !== content) throw new Error('hammer ledger write verification failed');
  return filePath;
}

// Permanent charge/refund identities survive every head/series reset.
function durableChargeFields(ledger) {
  return Object.fromEntries(['repairEpochs', 'reviewHarnessRefunds', 'dispatchCharges', 'noWorkRefunds', 'pendingTransientCharge', 'targetChargeEpoch', 'operatorApprovalRearms', 'closerRevisionRearms', 'phaseInputsReplacement', 'nonCloserHeadResets', 'stopRepairReservations', 'selfErrorRefunds', 'hostRestartVoids']
    .filter(key => ledger?.[key] !== undefined).map(key => [key, ledger[key]]));
}

export function creditHammerDispatchBudgets(ledger, launchRequestId, budgets) {
  const charge = Object.values(ledger.dispatchCharges || {}).find(value => value.launchRequestId === launchRequestId);
  if (charge) charge.refundedBudgets = { ...charge.refundedBudgets,
    ...Object.fromEntries(Object.entries(budgets).filter(([, credited]) => credited)) };
}

// Credit every budget a charge has not already had back. Shared by the RCV-08
// no-work refund and the HOSTRESTARTROUNDVOID-01 void; each keeps its own receipt.
function creditChargeInFull(ledger, charge, launchRequestId, now) {
  const down = count => Math.max(0, Number(count || 0) - 1);
  const credited = charge.refundedBudgets || {};
  const seriesMatches = ledger.jobKey === charge.jobKey && !credited.pr;
  const targetMatches = ledger.targetRemediationSha === charge.headSha
    && ledger.targetChargeEpoch === charge.targetEpoch && !credited.head;
  const lifetime = !credited.lifetime;
  // Older closer writes used the lifetime total as the series count. Recover
  // the series count only when the durable charges account for the full total.
  const lifetimeStop = ledger.lifetimeSuppressed
    && ledger.suppressionState === HAMMER_RETRY_CAP_LIFETIME_SUPPRESSION_STATE;
  const inflatedSeriesCount = lifetimeStop && ledger.attemptCount === ledger.lifetimeAttemptCount
    && ledger.attemptCount === ledger.suppressedAttemptCount && lifetimeChargeTime(ledger, 1) !== null;
  const seriesCount = inflatedSeriesCount ? Math.min(ledger.attemptCount, Object.values(ledger.dispatchCharges)
    .filter(entry => entry.jobKey === ledger.jobKey && entry.refundedBudgets.pr !== true).length) : ledger.attemptCount;
  const attemptCount = seriesMatches ? down(seriesCount) : seriesCount;
  const targetStop = ledger.suppressionState === HAMMER_TARGET_REDRIVE_CAP_SUPPRESSION_STATE;
  const reopenSeries = attemptCount < HAMMER_RETRY_CAP_TOTAL_DISPATCHES
    && (seriesMatches || (lifetime && lifetimeStop) || (targetMatches && targetStop));
  const transient = Boolean(charge.transientGrantId) && !credited.transient;
  const transientHeads = { ...ledger.transientRetryHeads };
  if (transient) transientHeads[charge.headSha] = down(transientHeads[charge.headSha]);
  const doc = { ...ledger,
    lifetimeAttemptCount: lifetime ? down(ledger.lifetimeAttemptCount) : ledger.lifetimeAttemptCount,
    attemptCount,
    ...(reopenSeries ? { suppressed: false } : {}),
    ...(targetMatches ? { targetAttemptCount: down(ledger.targetAttemptCount), targetSuppressed: false } : {}),
    lifetimeSuppressed: lifetime ? false : ledger.lifetimeSuppressed,
    unexecutedLaunchRequestIds: [...new Set([...(ledger.unexecutedLaunchRequestIds || []), launchRequestId])],
    transientRetryHeads: transientHeads,
    updatedAt: now || ledger.updatedAt,
  };
  return { doc, budgets: { head: targetMatches, pr: seriesMatches, lifetime, transient } };
}

function validChargeCounters(ledger, charge) {
  return [ledger.attemptCount, ledger.targetAttemptCount, ledger.lifetimeAttemptCount]
    .every(count => Number.isSafeInteger(count) && count >= 0)
    && !(ledger.lifetimeAttemptCount < 1 && !charge.refundedBudgets?.lifetime);
}

function refundNoWorkUnlocked(rootDir, identity, options) {
  const { jobKey, headSha, launchRequestId, executionVerdict: verdict, dispatchKey, now } = options;
  const refuse = reason => ({ refunded: false, reason });
  if (!validNoWorkVerdict(verdict, launchRequestId)) return refuse('execution-not-proven-no-work');
  const ledger = readHammerRetryCapLedger(rootDir, identity);
  if (!ledger || ledger.__corrupt) return refuse('no-ledger');
  const entries = Object.entries(ledger.dispatchCharges || {});
  const entry = (dispatchKey && entries.find(([key]) => key === dispatchKey))
    || entries.find(([, charge]) => charge.launchRequestId === launchRequestId);
  if (!entry) return refuse('no-charged-attempt');
  const [key, charge] = entry;
  if (charge.launchRequestId !== launchRequestId || charge.attempt !== verdict.attempt
    || charge.jobKey !== normalizeKey(jobKey) || charge.headSha !== normalizeKey(headSha)) return refuse('charge-identity-mismatch');
  if (ledger.noWorkRefunds?.[key] || ledger.hostRestartVoids?.[key]) return refuse('already-refunded');
  if (!validChargeCounters(ledger, charge)) return refuse('invalid-charge-counters');
  const { doc, budgets } = creditChargeInFull(ledger, charge, launchRequestId, now);
  doc.noWorkRefunds = { ...ledger.noWorkRefunds, [key]: {
    verdictId: verdict.verdictId, launchRequestId, attempt: verdict.attempt,
    jobKey: charge.jobKey, headSha: charge.headSha, refundedAt: now || new Date().toISOString(), budgets,
  } };
  creditHammerDispatchBudgets(doc, launchRequestId, budgets);
  writeHammerRetryCapLedger(rootDir, identity, doc);
  return { refunded: true, reason: 'unexecuted', receipt: doc.noWorkRefunds[key] };
}

// HOSTRESTARTROUNDVOID-01: the orchestrator settles a closer killed by a host
// restart with a terminal class that does not charge an attempt. Give back
// every budget its dispatch charged, once per charge. The terminal class is the
// launch row's structured field; nothing else (free text, worker output) counts.
function voidHostRestartChargeUnlocked(rootDir, identity, { launchRequestId, dispatchKey, terminalClass, now } = {}) {
  const refuse = reason => ({ refunded: false, reason });
  const launch = normalizeKey(launchRequestId);
  if (!launch) return refuse('no-launch');
  const ledger = readHammerRetryCapLedger(rootDir, identity);
  if (!ledger || ledger.__corrupt) return refuse('no-ledger');
  const entries = Object.entries(ledger.dispatchCharges || {});
  const entry = (dispatchKey && entries.find(([key, charge]) => key === dispatchKey && charge.launchRequestId === launch))
    || entries.find(([, charge]) => charge.launchRequestId === launch);
  if (!entry) return refuse('no-charged-attempt');
  const [key, charge] = entry;
  const receipt = ledger.hostRestartVoids?.[key] || ledger.noWorkRefunds?.[key];
  if (receipt) return { ...refuse('already-refunded'), receipt };
  if (!validChargeCounters(ledger, charge)) return refuse('invalid-charge-counters');
  const { doc, budgets } = creditChargeInFull(ledger, charge, launch, now);
  doc.hostRestartVoids = { ...ledger.hostRestartVoids, [key]: {
    terminalClass, launchRequestId: launch, jobKey: charge.jobKey, headSha: charge.headSha,
    refundedAt: now || new Date().toISOString(), budgets,
  } };
  creditHammerDispatchBudgets(doc, launch, budgets);
  writeHammerRetryCapLedger(rootDir, identity, doc);
  return { refunded: true, reason: 'worker-lost-to-host-restart', receipt: doc.hostRestartVoids[key] };
}

function normalizeKey(value) {
  const str = String(value ?? '').trim();
  return str.length ? str : null;
}

// Coerce a persisted ledger count to a non-negative finite integer. An ABSENT
// value (null/undefined) is a legitimate fresh start (0). A PRESENT-but-non-finite
// value — e.g. an operator hand-editing the ledger to `"foo"` to unblock a PR —
// is treated as CORRUPTION and fails CLOSED to the lifetime ceiling, so the loop
// cannot be silently re-armed by `NaN > ceiling` evaluating false.
export function normalizeHammerLifetimeDispatchCeiling(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES;
  const int = Math.trunc(n);
  return int >= 0 ? int : HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES;
}

// Absent until the first refund, so ledgers without one keep their old shape.
function retryableFieldsForSeries(ledger) {
  const retryable = Math.max(0, Math.trunc(Number(ledger?.retryable) || 0));
  const retryableLaunchRequestIds = Array.isArray(ledger?.retryableLaunchRequestIds)
    ? ledger.retryableLaunchRequestIds.map(String)
    : [];
  if (retryable === 0 && retryableLaunchRequestIds.length === 0) return {};
  return { retryable, retryableLaunchRequestIds };
}

// STALECLOSER-03: per-HEAD transient-retry grants. Keyed by head and kept
// for the PR's lifetime, so head churn or a fresh review cannot re-arm a grant.
function transientRetryFields(ledger) {
  const raw = ledger?.transientRetryHeads;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const entries = Object.entries(raw)
    .map(([head, count]) => [normalizeKey(head), Math.max(0, Math.trunc(Number(count) || 0))])
    .filter(([head, count]) => head && count > 0);
  return entries.length ? {
    transientRetryHeads: Object.fromEntries(entries),
    ...(ledger.lastTransientRetryAt !== undefined ? { lastTransientRetryAt: ledger.lastTransientRetryAt } : {}),
  } : {};
}

function sanitizeLifetimeCount(rawValue, ceiling = HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES) {
  if (rawValue === null || rawValue === undefined) return 0;
  const n = Number(rawValue);
  if (!Number.isFinite(n)) return normalizeHammerLifetimeDispatchCeiling(ceiling);
  return Math.max(0, Math.trunc(n));
}

// STOPSTALE-03: alert delivery is an observation, not another hammer charge.
// Complete confirmed accounting proves the lifetime budget was already spent
// at the latest charge, even if an old writer later replaced the alert time.
// Legacy/partial/unconfirmed accounting cannot provide this earlier anchor.
function lifetimeChargeTime(ledger, ceiling) {
  if (ledger?.__corrupt || ceiling <= 0 || !ledger?.lifetimeSuppressed
    || !Number.isSafeInteger(ledger.lifetimeAttemptCount) || ledger.lifetimeAttemptCount < ceiling
    || !ledger.dispatchCharges || typeof ledger.dispatchCharges !== 'object' || Array.isArray(ledger.dispatchCharges)) return null;
  const charges = Object.values(ledger.dispatchCharges);
  const launches = new Set();
  let count = 0, latest = null;
  for (const charge of charges) {
    const at = Date.parse(charge?.chargedAt || '');
    const launch = normalizeKey(charge?.launchRequestId);
    if (!launch || launches.has(launch) || typeof charge?.chargedAt !== 'string' || !Number.isFinite(at)
      || charge.consumerVersion !== 1 || charge.attempt !== 1
      || !normalizeKey(charge.jobKey) || !normalizeKey(charge.headSha)
      || !charge.refundedBudgets || typeof charge.refundedBudgets !== 'object' || Array.isArray(charge.refundedBudgets)
      || (charge.refundedBudgets.lifetime !== undefined && typeof charge.refundedBudgets.lifetime !== 'boolean')) return null;
    launches.add(launch);
    if (charge.refundedBudgets.lifetime !== true) count++;
    latest = Math.max(latest ?? at, at);
  }
  return count === ledger.lifetimeAttemptCount ? latest : null;
}

// CLOSERREARM-01: the closer code that spent a budget is part of the charge. A
// re-arm is keyed by the head and the revision that may retry it, and survives
// every head, series and review reset like the other permanent identities.
export const CLOSER_REVISION_REARM_REASON = 'closer-revision-changed';
export function closerRevisionRearmKey(headSha, closerRevision) {
  const head = normalizeKey(headSha);
  const revision = normalizeKey(closerRevision);
  return head && revision ? `${head}@${revision}` : null;
}
// CLOSERREARM-02: the lifetime grant is keyed by (PR, revision) in the same
// table. A head's key always holds `@`, so the two shapes cannot collide.
export function closerRevisionLifetimeRearmKey(closerRevision) {
  const revision = normalizeKey(closerRevision);
  return revision ? `lifetime:${revision}` : null;
}

function lifetimeRearmCoversHead(ledger, head) {
  if (!head) return false;
  const receipts = ledger.closerRevisionRearms || {};
  if (Object.values(receipts).some(receipt => receipt?.scope === 'lifetime' && receipt.state === 'consumed'
    && [receipt.headSha, receipt.consumedHeadSha].some(value => normalizeKey(value) === head))) return true;
  // Older writers could record a late charge without consuming the superseded receipt.
  return Object.values(ledger.dispatchCharges || {}).some(charge => {
    const receipt = receipts[closerRevisionLifetimeRearmKey(charge?.closerRevision)];
    // A previously refunded attempt from this revision could predate the grant.
    return receipt?.scope === 'lifetime' && receipt.state === 'superseded'
      && !(charge.refundedBudgets?.lifetime === true && Date.parse(charge.chargedAt) < Date.parse(receipt.grantedAt))
      && [receipt.headSha, charge.headSha].some(value => normalizeKey(value) === head);
  });
}

/**
 * Decide, without writing anything, whether a hammer dispatch for this PR is
 * within the retry cap.
 *
 * The `jobKey` is the STABLE per-PR anchor — the reviewed head sha. It does NOT
 * change when a hammer moves the PR head (no fresh adversarial review is posted
 * while the review cycle is exhausted), so counting under it is robust across the
 * head churn a hammer causes. A genuinely fresh review head advances the jobKey
 * and resets the series.
 *
 * @returns {{
 *   jobKeyChanged: boolean,       // the fresh-review reset trigger fired
 *   priorAttemptCount: number,    // completed hammer dispatches counted so far
 *   nextAttemptCount: number,     // what the count becomes if we dispatch now
 *   alreadySuppressed: boolean,   // ledger already in the exhausted state (same series)
 *   capExhausted: boolean,        // dispatching now would exceed the cap → suppress instead
 *   alertAlreadyEmitted: boolean, // an operator alert already went out for this suppression
 *   resetFromJobKey: (string|null),
 * }}
 */
export function evaluateHammerRetryCap(ledger, {
  jobKey,
  headSha,
  lifetimeDispatchCeiling = HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES,
  closerRevision = REVIEW_SERVICE_REVISION,
} = {}) {
  const lifetimeCeiling = normalizeHammerLifetimeDispatchCeiling(lifetimeDispatchCeiling);
  const incomingJobKey = normalizeKey(jobKey);
  const ledgerJobKey = normalizeKey(ledger?.jobKey);
  // A job-key change is the fresh-review reset. Only counts as a change when both
  // sides are known AND differ — an unknown incoming jobKey never resets a live
  // series (fail toward keeping the cap in force / protecting quota).
  const jobKeyChanged = Boolean(
    ledger
      && ledgerJobKey
      && incomingJobKey
      && ledgerJobKey !== incomingJobKey,
  );
  // The ledger only ever counts CONFIRMED hammer launches (the closer increments
  // on the success path, never pre-exec), so an interrupted-mid-launch dispatch
  // never bumped it — there is no phantom increment to reclaim. A deploy bounce
  // during a launch simply never counted, which is the correct fail-safe.
  const priorAttemptCount = (!ledger || jobKeyChanged)
    ? 0
    : Math.max(0, Number(ledger.attemptCount || 0));
  const alreadySuppressed = Boolean(ledger?.suppressed) && !jobKeyChanged;
  const nextAttemptCount = priorAttemptCount + 1;
  // Lifetime accounting is NEVER reset by a jobKey change — a hammer that keeps
  // earning fresh reviews on the heads it moves must not be able to reset its own
  // total. Legacy ledgers (no lifetimeAttemptCount) seed from attemptCount, a safe
  // lower bound.
  const priorLifetimeCount = ledger
    ? sanitizeLifetimeCount(ledger.lifetimeAttemptCount ?? ledger.attemptCount, lifetimeCeiling)
    : 0;
  const nextLifetimeCount = priorLifetimeCount + 1;
  const lifetimeAlreadySuppressed = Boolean(ledger?.lifetimeSuppressed);
  const lifetimeCapExhausted = lifetimeAlreadySuppressed
    || nextLifetimeCount > lifetimeCeiling;
  const incomingTargetSha = normalizeKey(headSha);
  const ledgerTargetSha = normalizeKey(ledger?.targetRemediationSha);
  const targetShaChanged = Boolean(
    ledger
      && ledgerTargetSha
      && incomingTargetSha
      && ledgerTargetSha !== incomingTargetSha,
  );
  const priorTargetAttemptCount = (!ledger || targetShaChanged)
    ? 0
    : Math.max(0, Number(ledgerTargetSha ? (ledger.targetAttemptCount ?? 0) : 0));
  const nextTargetAttemptCount = priorTargetAttemptCount + 1;
  const targetAlreadySuppressed = Boolean(ledger?.targetSuppressed) && !targetShaChanged;
  const targetRedriveCapExhausted = targetAlreadySuppressed
    || nextTargetAttemptCount > HAMMER_RETRY_CAP_TOTAL_DISPATCHES;
  const seriesAlertAlreadyEmitted = alreadySuppressed && Boolean(ledger?.alertedAt);
  const lifetimeAlertAlreadyEmitted = lifetimeAlreadySuppressed && Boolean(ledger?.alertedAt);
  const targetAlertAlreadyEmitted = targetAlreadySuppressed && Boolean(ledger?.targetAlertedAt);
  // Three independent stop conditions. The MIDDLE term — the per-series cap of
  // HAMMER_RETRY_CAP_TOTAL_DISPATCHES (2, i.e. 1 hammer + 1 retry per reviewed
  // head) — is load-bearing: without it a PR that never converges on a stable
  // reviewed head (red CI / conflict / gate never green, so no fresh review
  // posts to advance the jobKey) is re-hammered up to the lifetime ceiling of 6
  // instead of 2 — a 3x over-dispatch and quota burn. It was dropped in #532
  // (3514e00), which reintroduced the runaway; do NOT collapse this back to
  // `alreadySuppressed || lifetimeCapExhausted`.
  const capExhausted = alreadySuppressed
    || nextAttemptCount > HAMMER_RETRY_CAP_TOTAL_DISPATCHES
    || targetRedriveCapExhausted
    || lifetimeCapExhausted;
  const approval = ledger?.operatorApprovalRearms?.[incomingTargetSha];
  const operatorApprovalApplied = !ledger?.__corrupt && lifetimeCeiling > 0
    && Boolean(incomingTargetSha && incomingJobKey) && !jobKeyChanged
    && ledger?.lastDispatchedHeadSha === incomingTargetSha
    && approval?.state === 'pending' && approval.reason === 'operator-approval-applied'
    && approval.jobKey === incomingJobKey && Number.isFinite(Date.parse(approval.grantedAt))
    && [ledger.attemptCount, ledger.lifetimeAttemptCount ?? ledger.attemptCount,
      ledger.targetAttemptCount ?? 0].every(count => Number.isSafeInteger(count) && count >= 0);
  // CLOSERREARM-01: a pending grant for this exact (head, running revision) is
  // one more attempt. Unlike an operator approval it never lifts the lifetime
  // ceiling, so the PR-wide bound still holds.
  const revisionRearm = ledger?.closerRevisionRearms?.[closerRevisionRearmKey(incomingTargetSha, closerRevision)];
  const closerRevisionRearmApplied = !operatorApprovalApplied && !ledger?.__corrupt && lifetimeCeiling > 0
    && !lifetimeCapExhausted && Boolean(incomingTargetSha && incomingJobKey) && !jobKeyChanged
    && revisionRearm?.state === 'pending' && revisionRearm.reason === CLOSER_REVISION_REARM_REASON
    && revisionRearm.jobKey === incomingJobKey && Number.isFinite(Date.parse(revisionRearm.grantedAt))
    && [ledger.attemptCount, ledger.lifetimeAttemptCount ?? ledger.attemptCount,
      ledger.targetAttemptCount ?? 0].every(count => Number.isSafeInteger(count) && count >= 0);
  // CLOSERREARM-02: a pending lifetime grant for the running revision is one
  // attempt past every cap, the lifetime ceiling included. It names the PR, not a
  // head, so head churn cannot multiply it; the lifetime grant below decides when
  // one may be written, and the charge that spends it makes the ceiling bind again.
  const lifetimeRearmKey = closerRevisionLifetimeRearmKey(closerRevision);
  const lifetimeRearm = lifetimeRearmKey ? ledger?.closerRevisionRearms?.[lifetimeRearmKey] : null;
  const closerRevisionLifetimeRearmApplied = !operatorApprovalApplied && !ledger?.__corrupt && lifetimeCeiling > 0
    && lifetimeCapExhausted
    && lifetimeRearm?.state === 'pending' && lifetimeRearm.scope === 'lifetime'
    && !lifetimeRearmCoversHead(ledger, incomingTargetSha)
    && !Object.values(ledger.dispatchCharges || {}).some(charge => charge?.refundedBudgets?.lifetime !== true
      && normalizeKey(charge?.closerRevision) === normalizeKey(closerRevision))
    && lifetimeRearm.reason === CLOSER_REVISION_REARM_REASON && Number.isFinite(Date.parse(lifetimeRearm.grantedAt))
    && [ledger.attemptCount, ledger.lifetimeAttemptCount ?? ledger.attemptCount,
      ledger.targetAttemptCount ?? 0].every(count => Number.isSafeInteger(count) && count >= 0);
  // An exhausted lifetime budget with complete confirmed charge accounting
  // predates any later re-alert. Otherwise require the active durable alert.
  // updatedAt also changes on repeat observations and is never an anchor.
  const lifetimeRecordedMs = lifetimeChargeTime(ledger, lifetimeCeiling);
  const capTimes = [
    ...(lifetimeRecordedMs !== null ? [lifetimeRecordedMs]
      : alreadySuppressed || lifetimeAlreadySuppressed ? [Date.parse(ledger?.alertedAt || '')] : []),
    ...(targetAlreadySuppressed ? [Date.parse(ledger?.targetAlertedAt || '')] : []),
  ];
  const recordedAt = capTimes.length && capTimes.every(Number.isFinite)
    ? new Date(Math.max(...capTimes)).toISOString() : null;
  return {
    recordedAt,
    ...(operatorApprovalApplied ? { operatorApprovalApplied: true } : {}),
    // One flag for every consumer that asks "is a closer-revision grant in force";
    // the lifetime flag below names which one.
    ...(closerRevisionRearmApplied || closerRevisionLifetimeRearmApplied ? { closerRevisionRearmApplied: true } : {}),
    ...(closerRevisionLifetimeRearmApplied ? { closerRevisionLifetimeRearmApplied: true } : {}),
    jobKeyChanged,
    priorAttemptCount,
    nextAttemptCount,
    priorLifetimeCount,
    nextLifetimeCount,
    priorTargetAttemptCount,
    nextTargetAttemptCount,
    lifetimeDispatchCeiling: lifetimeCeiling,
    alreadySuppressed,
    lifetimeAlreadySuppressed,
    lifetimeCapExhausted: operatorApprovalApplied || closerRevisionLifetimeRearmApplied ? false : lifetimeCapExhausted,
    targetShaChanged,
    targetAlreadySuppressed,
    targetRedriveCapExhausted,
    capExhausted: operatorApprovalApplied || closerRevisionRearmApplied || closerRevisionLifetimeRearmApplied
      ? false : capExhausted,
    seriesAlertAlreadyEmitted,
    lifetimeAlertAlreadyEmitted,
    targetAlertAlreadyEmitted,
    alertAlreadyEmitted: seriesAlertAlreadyEmitted
      || lifetimeAlertAlreadyEmitted
      || targetAlertAlreadyEmitted,
    resetFromJobKey: jobKeyChanged ? ledgerJobKey : null,
    headSha: incomingTargetSha,
  };
}

/**
 * Record a hammer dispatch against the per-PR ledger, applying the fresh-review
 * reset when the job key advanced. Increments the attempt counter and appends the
 * dispatched head for observability. Returns the persisted ledger.
 */
function recordHammerRetryDispatchUnlocked(rootDir, identity, {
  jobKey,
  headSha,
  dispatchKey = null,
  launchRequestId = null,
  waitBudget = null,
  preserveSuppression = false,
  lifetimeDispatchCeiling = HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES,
  closerRevision = REVIEW_SERVICE_REVISION,
  now = null,
} = {}) {
  const existing = readHammerRetryCapLedger(rootDir, identity);
  if (dispatchKey && existing?.__corrupt) throw new Error('cannot charge recovered dispatch: corrupt hammer retry ledger');
  if (dispatchKey && existing?.chargedDispatchKeys !== undefined
    && (!Array.isArray(existing.chargedDispatchKeys)
      || existing.chargedDispatchKeys.some(key => typeof key !== 'string'))) {
    throw new Error('cannot charge recovered dispatch: invalid charged dispatch keys');
  }
  const chargeKey = normalizeKey(dispatchKey) || normalizeKey(launchRequestId);
  const priorCharge = existing?.dispatchCharges?.[chargeKey]
    || (launchRequestId && Object.values(existing?.dispatchCharges || {}).find(charge => charge.launchRequestId === launchRequestId));
  if (priorCharge) {
    const charge = priorCharge;
    if (charge.jobKey !== normalizeKey(jobKey) || charge.headSha !== normalizeKey(headSha)
      || (charge.launchRequestId && launchRequestId && charge.launchRequestId !== launchRequestId)) {
      throw new Error('hammer charge identity mismatch');
    }
    if (!charge.launchRequestId && launchRequestId) {
      charge.launchRequestId = launchRequestId;
      writeHammerRetryCapLedger(rootDir, identity, existing);
    }
    return existing;
  }
  // Receipt recovery may repeat after a crash between the charge and record
  // persistence. Keys survive series resets, just like lifetime charges.
  if (dispatchKey && existing?.chargedDispatchKeys?.includes(dispatchKey)) return existing;
  const decision = evaluateHammerRetryCap(existing, { jobKey, headSha, lifetimeDispatchCeiling, closerRevision });
  const incomingJobKey = normalizeKey(jobKey);
  const head = normalizeKey(headSha);
  const existingTargetSha = normalizeKey(existing?.targetRemediationSha);
  const targetShaChanged = Boolean(existing && existingTargetSha && head && existingTargetSha !== head);
  // On a fresh-review reset the head history restarts; otherwise accumulate.
  const priorHeads = (!existing || decision.jobKeyChanged)
    ? []
    : (Array.isArray(existing.dispatchHeads) ? existing.dispatchHeads : []);
  const dispatchHeads = head && !priorHeads.includes(head)
    ? [...priorHeads, head]
    : priorHeads;
  const priorDispatched = (!existing || decision.jobKeyChanged)
    ? []
    : (Array.isArray(existing.closerDispatchedHeads) ? existing.closerDispatchedHeads : []);
  const closerDispatchedHeads = head && !priorDispatched.includes(head)
    ? [...priorDispatched, head]
    : priorDispatched;
  const doc = {
    ...durableChargeFields(existing),
    schemaVersion: HAMMER_RETRY_CAP_SCHEMA_VERSION,
    repo: identity.repo,
    prNumber: Number(identity.prNumber),
    jobKey: incomingJobKey || normalizeKey(existing?.jobKey),
    attemptCount: decision.nextAttemptCount,
    // Lifetime failure count survives fresh reviews; green lease waits are refunded.
    lifetimeAttemptCount: decision.nextLifetimeCount,
    targetRemediationSha: head || existingTargetSha,
    targetChargeEpoch: targetShaChanged || !existing?.targetChargeEpoch ? randomUUID() : existing.targetChargeEpoch,
    targetAttemptCount: targetShaChanged ? 1 : decision.nextTargetAttemptCount,
    // Refunded exits belong to the series, like attemptCount.
    ...retryableFieldsForSeries(decision.jobKeyChanged ? null : existing),
    ...deferralFieldsForSeries(existing, decision.jobKeyChanged),
    ...transientRetryFields(existing),
    ...(existing?.unexecutedLaunchRequestIds ? { unexecutedLaunchRequestIds: existing.unexecutedLaunchRequestIds } : {}),
    ...(existing?.operatorHoldRefundStopKeys ? { operatorHoldRefundStopKeys: existing.operatorHoldRefundStopKeys } : {}),
    ...(existing?.operatorHoldRefundedAt ? { operatorHoldRefundedAt: existing.operatorHoldRefundedAt } : {}),
    dispatchHeads,
    closerDispatchedHeads,
    ...(dispatchKey || existing?.chargedDispatchKeys ? {
      chargedDispatchKeys: [...(existing?.chargedDispatchKeys || []), ...(dispatchKey ? [dispatchKey] : [])],
    } : {}),
    lastDispatchedHeadSha: head || existing?.lastDispatchedHeadSha || null,
    // A dispatch clears any stale PER-SERIES suppression from a prior series (the
    // reset path). Within the same series we never reach here while suppressed
    // (the closer refuses to dispatch). The LIFETIME suppression is not cleared
    // by a dispatch — but the closer never dispatches once lifetimeCapExhausted,
    // so reaching here always means the lifetime ceiling has not been hit.
    suppressed: false,
    lifetimeSuppressed: false,
    targetSuppressed: false,
    suppressionState: null,
    suppressedJobKey: null,
    suppressedHeadSha: null,
    suppressedAttemptCount: null,
    alertedAt: null,
    targetAlertedAt: null,
    createdAt: existing?.createdAt || now || null,
    updatedAt: now || existing?.updatedAt || null,
    ...(preserveSuppression && existing ? Object.fromEntries([
      'suppressed', 'lifetimeSuppressed', 'targetSuppressed', 'suppressionState',
      'suppressedJobKey', 'suppressedHeadSha', 'suppressedAttemptCount', 'alertedAt', 'targetAlertedAt',
    ].filter(key => Object.hasOwn(existing, key)).map(key => [key, existing[key]])) : {}),
  };
  const approval = existing?.operatorApprovalRearms?.[head];
  // The ledger lock orders the grant before this new charge. Producer clocks
  // can differ in precision; duplicate/recovered charges already returned above.
  if (approval?.state === 'pending' && approval.jobKey === doc.jobKey) {
    doc.operatorApprovalRearms = { ...existing.operatorApprovalRearms, [head]: { ...approval,
      state: 'consumed', consumedAt: now || new Date().toISOString(), launchRequestId, dispatchKey } };
  }
  const rearmKey = closerRevisionRearmKey(head, closerRevision);
  const rearm = rearmKey ? existing?.closerRevisionRearms?.[rearmKey] : null;
  if (rearm?.state === 'pending' && rearm.jobKey === doc.jobKey) {
    doc.closerRevisionRearms = { ...existing.closerRevisionRearms, [rearmKey]: { ...rearm,
      state: 'consumed', consumedAt: now || new Date().toISOString(), launchRequestId, dispatchKey } };
  }
  const lifetimeRearmKey = closerRevisionLifetimeRearmKey(closerRevision);
  const lifetimeRearm = lifetimeRearmKey ? existing?.closerRevisionRearms?.[lifetimeRearmKey] : null;
  if (lifetimeRearm?.scope === 'lifetime'
    && ['pending', 'superseded'].includes(lifetimeRearm.state)) {
    doc.closerRevisionRearms = { ...doc.closerRevisionRearms, [lifetimeRearmKey]: { ...lifetimeRearm,
      state: 'consumed', consumedAt: now || new Date().toISOString(), consumedHeadSha: head, launchRequestId, dispatchKey } };
  }
  if (chargeKey) {
    const pending = existing?.pendingTransientCharge;
    const transient = pending?.headSha === head && pending.jobKey === doc.jobKey ? pending : null;
    doc.dispatchCharges = { ...existing?.dispatchCharges, [chargeKey]: {
      launchRequestId: normalizeKey(launchRequestId), attempt: 1, consumerVersion: 1, waitBudget,
      targetEpoch: doc.targetChargeEpoch, refundedBudgets: {},
      closerRevision: normalizeKey(closerRevision),
      jobKey: doc.jobKey, headSha: head, chargedAt: now || new Date().toISOString(),
      transientGrantId: transient?.id || null,
    } };
    if (transient) doc.pendingTransientCharge = null;
  }
  writeHammerRetryCapLedger(rootDir, identity, doc);
  return doc;
}

/**
 * Stamp the per-PR ledger with the cap-exhausted suppression state. Head-churn
 * cannot clear it — it is anchored to the stable job key. `alertEmitted` records
 * whether the operator alert went out so subsequent suppressed ticks don't
 * re-alert (the alert transport being down leaves `alertEmitted=false`, which is
 * how a later tick retries the alert — fail-open, never crash).
 */
function markHammerRetryCapExhaustedUnlocked(rootDir, identity, {
  jobKey,
  headSha,
  attemptCount,
  seriesAttemptCount = attemptCount,
  alertEmitted = false,
  lifetime = false,
  target = false,
  now = null,
} = {}) {
  const existing = readHammerRetryCapLedger(rootDir, identity);
  const incomingJobKey = normalizeKey(jobKey);
  const head = normalizeKey(headSha);
  const existingTargetSha = normalizeKey(existing?.targetRemediationSha);
  const targetShaChanged = Boolean(
    existing
      && existingTargetSha
      && head
      && existingTargetSha !== head,
  );
  // Refunds belong to the series: a suppression stamped for a fresh review's
  // job key must not carry the previous series' spent refund into it.
  const existingJobKey = normalizeKey(existing?.jobKey);
  const jobKeyChanged = Boolean(incomingJobKey && existingJobKey && incomingJobKey !== existingJobKey);
  const priorHeads = Array.isArray(existing?.dispatchHeads) ? existing.dispatchHeads : [];
  const dispatchHeads = head && !priorHeads.includes(head) ? [...priorHeads, head] : priorHeads;
  // A lifetime exhaustion (or one already stamped) is immune to the fresh-review
  // reset: `lifetimeSuppressed` is never cleared by a jobKey change, so a hammer
  // cannot re-arm the loop by earning a fresh review on the head it moved.
  const lifetimeSuppressed = Boolean(lifetime) || Boolean(existing?.lifetimeSuppressed);
  const targetSuppressed = Boolean(target) || (Boolean(existing?.targetSuppressed) && !targetShaChanged);
  const doc = {
    ...durableChargeFields(existing),
    schemaVersion: HAMMER_RETRY_CAP_SCHEMA_VERSION,
    repo: identity.repo,
    prNumber: Number(identity.prNumber),
    jobKey: incomingJobKey || normalizeKey(existing?.jobKey),
    attemptCount: Number.isFinite(Number(seriesAttemptCount))
      ? Number(seriesAttemptCount)
      : Math.max(0, Number(existing?.attemptCount || 0)),
    lifetimeAttemptCount: sanitizeLifetimeCount(
      existing?.lifetimeAttemptCount ?? existing?.attemptCount,
    ),
    targetRemediationSha: head || existingTargetSha,
    targetChargeEpoch: targetShaChanged || !existing?.targetChargeEpoch ? randomUUID() : existing.targetChargeEpoch,
    targetAttemptCount: targetShaChanged
      ? 0
      : Math.max(0, Number(existing?.targetAttemptCount ?? existing?.attemptCount ?? 0)),
    lifetimeSuppressed,
    targetSuppressed,
    ...retryableFieldsForSeries(jobKeyChanged ? null : existing),
    ...deferralFieldsForSeries(existing, jobKeyChanged),
    ...transientRetryFields(existing),
    ...(existing?.unexecutedLaunchRequestIds ? { unexecutedLaunchRequestIds: existing.unexecutedLaunchRequestIds } : {}),
    ...(existing?.operatorHoldRefundStopKeys ? { operatorHoldRefundStopKeys: existing.operatorHoldRefundStopKeys } : {}),
    ...(existing?.operatorHoldRefundedAt ? { operatorHoldRefundedAt: existing.operatorHoldRefundedAt } : {}),
    dispatchHeads,
    // A refusal is not a dispatch: carry the dispatch-only list unchanged.
    ...(Array.isArray(existing?.closerDispatchedHeads) && !jobKeyChanged
      ? { closerDispatchedHeads: existing.closerDispatchedHeads } : {}),
    lastDispatchedHeadSha: head || existing?.lastDispatchedHeadSha || null,
    suppressed: true,
    suppressionState: lifetimeSuppressed
      ? HAMMER_RETRY_CAP_LIFETIME_SUPPRESSION_STATE
      : targetSuppressed
      ? HAMMER_TARGET_REDRIVE_CAP_SUPPRESSION_STATE
      : HAMMER_RETRY_CAP_SUPPRESSION_STATE,
    suppressedJobKey: incomingJobKey || normalizeKey(existing?.jobKey),
    suppressedHeadSha: head || existing?.suppressedHeadSha || null,
    suppressedAttemptCount: Number.isFinite(Number(attemptCount))
      ? Number(attemptCount)
      : Math.max(0, Number(existing?.attemptCount || 0)),
    // STOPSTALE-03: a repeated alert observes the same stop; it must not move
    // the freshness boundary past a review posted after that stop. Lifetime
    // suppression survives job-key changes; series/target anchors do not.
    alertedAt: !target && alertEmitted
      ? ((lifetimeSuppressed ? existing?.lifetimeSuppressed : existing?.suppressed && !jobKeyChanged)
          ? existing?.alertedAt || now || null : now || null)
      : (existing?.alertedAt || null),
    targetAlertedAt: target && alertEmitted
      ? ((existing?.targetSuppressed && !targetShaChanged)
          ? existing?.targetAlertedAt || now || null : now || null)
      : (targetShaChanged ? null : (existing?.targetAlertedAt || null)),
    createdAt: existing?.createdAt || now || null,
    updatedAt: now || existing?.updatedAt || null,
  };
  writeHammerRetryCapLedger(rootDir, identity, doc);
  return doc;
}

/**
 * HAMBG-02: refund the charged dispatch of a hammer that exited without
 * closing its PR, or (CLOSERREUSE-01) that died of an infrastructure cause
 * without pushing (see HAMMER_EXITED_WITHOUT_CLOSE_RETRY_BUDGET). `attemptCount`
 * (and `targetAttemptCount` for the same target head) goes down by one and
 * `retryable` goes up by one. A launch is refunded at most
 * once, however many ticks observe it. The lifetime count is not touched.
 *
 * Refuses when the ledger is absent or corrupt, the series moved on (new
 * jobKey), the series is suppressed, nothing is charged, or the budget is spent.
 * Those cases leave the attempt charged, which is the safe direction.
 *
 * @returns {{ refunded: boolean, reason: string, retryable: number }}
 */
function refundHammerRetryDispatchUnlocked(rootDir, identity, {
  jobKey,
  headSha,
  launchRequestId,
  executionVerdict,
  dispatchKey,
  budget = HAMMER_EXITED_WITHOUT_CLOSE_RETRY_BUDGET,
  now = null,
} = {}) {
  if (executionVerdict !== undefined) return refundNoWorkUnlocked(rootDir, identity, {
    jobKey, headSha, launchRequestId, executionVerdict, dispatchKey, now,
  });
  const existing = readHammerRetryCapLedger(rootDir, identity);
  const series = retryableFieldsForSeries(existing);
  const retryable = series.retryable || 0;
  const refundedLaunches = series.retryableLaunchRequestIds || [];
  const launch = normalizeKey(launchRequestId);
  const refuse = (reason) => ({ refunded: false, reason, retryable });
  if (!existing || existing.__corrupt) return refuse('no-ledger');
  const ledgerJobKey = normalizeKey(existing.jobKey);
  const incomingJobKey = normalizeKey(jobKey);
  if (ledgerJobKey && incomingJobKey && ledgerJobKey !== incomingJobKey) return refuse('series-changed');
  if (launch && (refundedLaunches.includes(launch) || existing.deferralLaunches?.includes(launch) || existing.leaseWaitLaunches?.includes(launch)
    || existing.unexecutedLaunchRequestIds?.includes(launch)
    || existing.phaseInputsReplacement?.launchRequestId === launch)) return refuse('already-refunded');
  if (existing.suppressed || existing.lifetimeSuppressed || existing.targetSuppressed) return refuse('suppressed');
  const attemptCount = Math.max(0, Math.trunc(Number(existing.attemptCount) || 0));
  if (attemptCount === 0) return refuse('no-charged-attempt');
  if (retryable >= Math.max(0, Math.trunc(Number(budget) || 0))) return refuse('retry-budget-exhausted');
  const head = normalizeKey(headSha);
  const targetMatches = Boolean(head) && normalizeKey(existing.targetRemediationSha) === head;
  const doc = {
    ...existing,
    attemptCount: attemptCount - 1,
    targetAttemptCount: targetMatches
      ? Math.max(0, Math.trunc(Number(existing.targetAttemptCount) || 0) - 1)
      : existing.targetAttemptCount,
    retryable: retryable + 1,
    retryableLaunchRequestIds: [...refundedLaunches, launch].filter(Boolean),
    updatedAt: now || existing.updatedAt || null,
  };
  creditHammerDispatchBudgets(doc, launch, { pr: true, head: targetMatches });
  writeHammerRetryCapLedger(rootDir, identity, doc);
  return { refunded: true, reason: 'hammer-exited-without-close', retryable: retryable + 1 };
}

// RCV-08: canonical no-work evidence takes the full per-charge path above.
// Legacy foreign-owner / label-gate settlement remains separate and cannot
// authorize a full lifetime/transient refund without the shared verdict.
function refundUnexecutedHammerDispatchUnlocked(rootDir, identity, { jobKey, headSha, launchRequestId, now, foreignLaunch = false, executionVerdict, dispatchKey } = {}) {
  if (executionVerdict !== undefined) return refundNoWorkUnlocked(rootDir, identity, {
    jobKey, headSha, launchRequestId, executionVerdict, dispatchKey, now,
  });
  const ledger = readHammerRetryCapLedger(rootDir, identity);
  if (!ledger || ledger.__corrupt) return { refunded: false, reason: 'no-ledger' };
  if (normalizeKey(ledger.jobKey) !== normalizeKey(jobKey)) return { refunded: false, reason: 'series-changed' };
  const launch = normalizeKey(launchRequestId);
  if (!launch) return { refunded: false, reason: 'no-launch' };
  const launches = ledger.unexecutedLaunchRequestIds || [];
  if (launches.includes(launch)) return { refunded: false, reason: 'already-refunded' };
  if (ledger.phaseInputsReplacement?.launchRequestId === launch) return { refunded: false, reason: 'already-refunded' };
  // An older refund must not subtract the same dispatch twice.
  if (ledger.retryableLaunchRequestIds?.includes(launch) || ledger.deferralLaunches?.includes(launch) || ledger.leaseWaitLaunches?.includes(launch)) {
    return { refunded: false, reason: 'already-refunded' };
  }
  const down = (count) => Math.max(0, Number(count || 0) - 1);
  if (!ledger.attemptCount) return { refunded: false, reason: 'no-charged-attempt' };
  const doc = {
    ...ledger,
    attemptCount: down(ledger.attemptCount),
    // REBASEPROV-01: an unrelated owner was never a hammer firing at all.
    ...(foreignLaunch ? { lifetimeAttemptCount: down(ledger.lifetimeAttemptCount), lifetimeSuppressed: false } : {}),
    targetAttemptCount: normalizeKey(ledger.targetRemediationSha) === normalizeKey(headSha)
      ? down(ledger.targetAttemptCount) : ledger.targetAttemptCount,
    unexecutedLaunchRequestIds: [...launches, launch],
    suppressed: false,
    targetSuppressed: false,
    updatedAt: now || ledger.updatedAt,
  };
  creditHammerDispatchBudgets(doc, launch, { pr: true,
    head: normalizeKey(ledger.targetRemediationSha) === normalizeKey(headSha), lifetime: foreignLaunch });
  writeHammerRetryCapLedger(rootDir, identity, doc);
  return { refunded: true, reason: 'unexecuted' };
}

export const HAMMER_TRANSIENT_RETRY_PER_HEAD = 1;

/**
 * STALECLOSER-03: re-open the series/target cap for ONE more hammer on a
 * closer-authored stale head whose only blockers were transient (exact-head CI
 * pending, mergeability UNKNOWN). The caller grants only when the shared
 * `closerAuthoredStaleEligible` predicate now reads eligible for `headSha`.
 * The grant is bounded per HEAD (`HAMMER_TRANSIENT_RETRY_PER_HEAD`), never
 * touches the lifetime count, and refuses once the lifetime ceiling is hit, so
 * the lifetime ceiling stays the hard stop.
 *
 * @returns {{ granted: boolean, reason: string, headGrants: number }}
 */
function grantTransientHammerRetryUnlocked(rootDir, identity, {
  jobKey,
  headSha,
  lifetimeDispatchCeiling = HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES,
  perHeadLimit = HAMMER_TRANSIENT_RETRY_PER_HEAD,
  now = null,
} = {}) {
  const existing = readHammerRetryCapLedger(rootDir, identity);
  const head = normalizeKey(headSha);
  const heads = transientRetryFields(existing).transientRetryHeads || {};
  const headGrants = head ? (heads[head] || 0) : 0;
  const refuse = (reason) => ({ granted: false, reason, headGrants });
  if (!existing || existing.__corrupt) return refuse('no-ledger');
  if (!head) return refuse('no-head');
  const ledgerJobKey = normalizeKey(existing.jobKey);
  const incomingJobKey = normalizeKey(jobKey);
  if (ledgerJobKey && incomingJobKey && ledgerJobKey !== incomingJobKey) return refuse('series-changed');
  const decision = evaluateHammerRetryCap(existing, { jobKey, headSha: head, lifetimeDispatchCeiling });
  if (decision.lifetimeCapExhausted) return refuse('lifetime-ceiling-reached');
  if (!decision.capExhausted) return refuse('cap-not-exhausted');
  if (headGrants >= Math.max(0, Math.trunc(Number(perHeadLimit) || 0))) return refuse('transient-retry-head-exhausted');
  const reopenedCount = HAMMER_RETRY_CAP_TOTAL_DISPATCHES - 1;
  const targetMatches = normalizeKey(existing.targetRemediationSha) === head;
  const otherHeads = { ...heads };
  delete otherHeads[head];
  const doc = {
    ...existing,
    attemptCount: Math.min(Math.max(0, Math.trunc(Number(existing.attemptCount) || 0)), reopenedCount),
    targetAttemptCount: targetMatches
      ? Math.min(Math.max(0, Math.trunc(Number(existing.targetAttemptCount) || 0)), reopenedCount)
      : existing.targetAttemptCount,
    suppressed: false,
    targetSuppressed: false,
    suppressionState: null,
    suppressedJobKey: null,
    suppressedHeadSha: null,
    suppressedAttemptCount: null,
    transientRetryHeads: { ...otherHeads, [head]: headGrants + 1 },
    pendingTransientCharge: { id: randomUUID(), headSha: head, jobKey: existing.jobKey },
    lastTransientRetryAt: now || null,
    updatedAt: now || existing.updatedAt || null,
  };
  writeHammerRetryCapLedger(rootDir, identity, { ...doc, ...transientRetryFields(doc) });
  return { granted: true, reason: 'closer-authored-stale-transient-retry', headGrants: headGrants + 1 };
}

// LEASEPARK-01: lifetime refund budget survives fresh reviews, bounding the
// total extra launches even if every launch pushes and changes the job key.
const HAMMER_DEFERRAL_LAUNCH_LIMIT = 12;
const HAMMER_DEFERRAL_WINDOW_MS = 6 * 3600_000;
const LIFETIME_DEFERRAL_REFUND_BUDGET = HAMMER_DEFERRAL_LAUNCH_LIMIT;
export function evaluateHammerDeferralQueue(ledger, now = new Date().toISOString()) {
  if (ledger?.overloadDeferral) {
    const receipt = ledger.overloadDeferral;
    return { expired: receipt.overloadAlert === true,
      backoff: !Number.isFinite(receipt.nextRetryAt)
        || Date.parse(now) / 1000 < receipt.nextRetryAt };
  }
  if (ledger?.leaseWaitExhausted === true) {
    const next = Date.parse(ledger.deferralNextAt);
    return { expired: false, backoff: Boolean(ledger.laneBusyDeferral)
      && (!Number.isFinite(next) || !Number.isFinite(Date.parse(now)) || Date.parse(now) < next) };
  }
  const nowMs = Date.parse(now);
  const started = Date.parse(ledger?.deferralStartedAt);
  const next = Date.parse(ledger?.deferralNextAt);
  const expired = !Number.isFinite(nowMs) || !Number.isFinite(started)
    || !Array.isArray(ledger?.deferralLaunches)
    || ledger.deferralLaunches.length >= HAMMER_DEFERRAL_LAUNCH_LIMIT
    || nowMs - started >= HAMMER_DEFERRAL_WINDOW_MS;
  return { expired, backoff: !Number.isFinite(next) || nowMs < next };
}
function deferralFieldsForSeries(existing, jobKeyChanged = false) {
  const launches = Array.isArray(existing?.deferralLaunches) ? existing.deferralLaunches : [];
  // Legacy ledgers cannot prove how many earlier series refunded lifetime
  // charges. Refuse further lifetime refunds until an operator reconciles them.
  const raw = existing?.lifetimeDeferralRefundCount ?? (existing ? LIFETIME_DEFERRAL_REFUND_BUDGET : 0);
  const lifetimeDeferralRefundCount = Number.isSafeInteger(raw) && raw >= 0
    ? Math.min(LIFETIME_DEFERRAL_REFUND_BUDGET, raw) : LIFETIME_DEFERRAL_REFUND_BUDGET;
  return {
    ...(existing?.overloadDeferral ? { overloadDeferral: existing.overloadDeferral } : {}),
    ...(existing?.lastOverloadDeferral ? { lastOverloadDeferral: existing.lastOverloadDeferral } : {}),
    deferralLaunches: jobKeyChanged ? [] : launches,
    ...(existing?.laneBusyDeferral ? { laneBusyDeferral: jobKeyChanged ? null : existing.laneBusyDeferral } : {}),
    ...(existing?.leaseWaitLaunches && !jobKeyChanged ? { leaseWaitLaunches: existing.leaseWaitLaunches } : {}),
    ...(existing?.leaseWaitExhausted === true && !jobKeyChanged ? { leaseWaitExhausted: true } : {}),
    deferralStartedAt: jobKeyChanged ? null : existing?.deferralStartedAt || null,
    deferralNextAt: jobKeyChanged ? null : existing?.deferralNextAt || null,
    lifetimeDeferralRefundCount,
  };
}

// Contention has its own bounded history, separate from ordinary retry refunds.
function deferHammerRetryDispatchUnlocked(rootDir, identity, { jobKey, launchRequestId, headSha, now, retainCharge = false,
  leaseWaitExhausted = false, laneBusy = false, laneBusyHeadSha = headSha, overloadEvidence } = {}) {
  const ledger = readHammerRetryCapLedger(rootDir, identity);
  if (!ledger || ledger.__corrupt || ledger.jobKey !== jobKey || !launchRequestId) return null;
  const fields = deferralFieldsForSeries(ledger);
  const launches = leaseWaitExhausted ? (fields.leaseWaitLaunches || []) : fields.deferralLaunches;
  if (fields.deferralLaunches.includes(launchRequestId) || fields.leaseWaitLaunches?.includes(launchRequestId)) return ledger;
  const alreadyRefunded = ledger.retryableLaunchRequestIds?.includes(launchRequestId) === true
    || ledger.unexecutedLaunchRequestIds?.includes(launchRequestId) === true
    || ledger.phaseInputsReplacement?.launchRequestId === launchRequestId;
  const deferredAt = now || new Date().toISOString();
  // An exhausted incident can suppress refunds only in its own job and window.
  const archived = ledger.lastOverloadDeferral;
  const inheritExhaustion = archived?.overloadAlert && archived.jobKey === jobKey
    && Date.parse(deferredAt) >= Date.parse(archived.exhaustedAt)
    && Date.parse(deferredAt) - Date.parse(archived.exhaustedAt) < 30 * 60 * 1000;
  const refund = !retainCharge && !(overloadEvidence && inheritExhaustion)
    && !alreadyRefunded && (leaseWaitExhausted || launches.length < HAMMER_DEFERRAL_LAUNCH_LIMIT) && ledger.attemptCount > 0;
  const lifetimeRefund = refund && (leaseWaitExhausted || fields.lifetimeDeferralRefundCount < LIFETIME_DEFERRAL_REFUND_BUDGET);
  const laneBusyLaunches = laneBusy && ledger.laneBusyDeferral?.headSha === laneBusyHeadSha
    && Array.isArray(ledger.laneBusyDeferral.launches)
    ? ledger.laneBusyDeferral.launches : [];
  const count = (laneBusy ? laneBusyLaunches.length : launches.length) + 1;
  const doc = { ...ledger, ...fields,
    ...(overloadEvidence ? { overloadDeferral: deferOverload(
      `${identity.repo}#${identity.prNumber}`, overloadEvidence, ledger.overloadDeferral || (inheritExhaustion ? archived : null),
      Date.parse(deferredAt) / 1000,
    ) } : {}),
    attemptCount: refund ? Math.max(0, ledger.attemptCount - 1) : ledger.attemptCount,
    lifetimeAttemptCount: lifetimeRefund ? Math.max(0, ledger.lifetimeAttemptCount - 1) : ledger.lifetimeAttemptCount,
    lifetimeDeferralRefundCount: fields.lifetimeDeferralRefundCount + (lifetimeRefund && !leaseWaitExhausted ? 1 : 0),
    targetAttemptCount: refund && ledger.targetRemediationSha === headSha
      ? Math.max(0, ledger.targetAttemptCount - 1) : ledger.targetAttemptCount,
    leaseWaitExhausted,
    ...(laneBusy ? { laneBusyDeferral: { headSha: laneBusyHeadSha, launches: [...laneBusyLaunches, launchRequestId].slice(-64) } }
      : ledger.laneBusyDeferral ? { laneBusyDeferral: null } : {}),
    ...(leaseWaitExhausted
      ? { leaseWaitLaunches: [...launches, launchRequestId].slice(-64) }
      : { deferralLaunches: [...launches, launchRequestId] }),
    deferralStartedAt: leaseWaitExhausted ? fields.deferralStartedAt : ledger.deferralStartedAt || deferredAt,
    deferralNextAt: leaseWaitExhausted && !laneBusy ? deferredAt : new Date(Date.parse(deferredAt) + Math.min(1800, 60 * 2 ** Math.min(count, 5)) * 1000).toISOString(),
    updatedAt: deferredAt,
  };
  if (!retainCharge) creditHammerDispatchBudgets(doc, launchRequestId, { pr: refund,
    head: refund && ledger.targetRemediationSha === headSha, lifetime: lifetimeRefund });
  writeHammerRetryCapLedger(rootDir, identity, doc);
  return doc;
}

// Exhaustion relinquishes the overload hold to normal closer selection. The
// ordinary attempt/lease predicates still apply, without further overload refunds.
export function releaseHammerOverloadDeferral(rootDir, identity) {
  return mutateHammerLedger(rootDir, identity, () => {
    const ledger = readHammerRetryCapLedger(rootDir, identity);
    if (!ledger?.overloadDeferral?.overloadAlert) return ledger;
    const archived = ledger.lastOverloadDeferral;
    const elapsed = Date.parse(ledger.updatedAt) - Date.parse(archived?.exhaustedAt);
    // Releasing an inherited exhaustion must not slide its incident window.
    const exhaustedAt = archived?.jobKey === ledger.jobKey && elapsed >= 0 && elapsed < 30 * 60 * 1000
      ? archived.exhaustedAt : ledger.updatedAt;
    const doc = { ...ledger, lastOverloadDeferral: { ...ledger.overloadDeferral,
      jobKey: ledger.jobKey, exhaustedAt },
      overloadDeferral: null, leaseWaitExhausted: true, deferralNextAt: null,
      laneBusyDeferral: null };
    writeHammerRetryCapLedger(rootDir, identity, doc);
    return doc;
  });
}

// Same stable-inode flock discipline as closer intent/automated recovery.
// All retry-ledger writers participate; atomic rename alone loses read/modify writes.
function mutateHammerLedger(rootDir, identity, mutate) {
  mkdirSync(hammerRetryCapDir(rootDir), { recursive: true });
  const fd = openSync(hammerRetryCapFilePath(rootDir, identity) + '.lock', 'a', 0o600);
  try {
    try { fsExt.flockSync(fd, 'exnb'); }
    catch (error) {
      if (['EAGAIN', 'EWOULDBLOCK'].includes(error.code)) {
        throw Object.assign(new Error('hammer retry ledger busy; retry on next observation'), { code: 'EBUSY' });
      }
      throw error;
    }
    return mutate();
  } finally { closeSync(fd); }
}

// REVIEWROUNDLEDGER-01: a hammer pass is a remediation round on the PR's
// per-PR round ledger. Keyed by the dispatch idempotency key (shared by the
// reservation, confirmed-launch and receipt-recovery paths) so one dispatch
// charges one round; best-effort, the hammer is already live.
function hammerRoundIds({ launchRequestId, dispatchKey } = {}) {
  const launch = normalizeKey(launchRequestId);
  return [dispatchKey ? `hammer:dispatch:${dispatchKey}` : null, launch ? `hammer:lrq:${launch}` : null]
    .filter(Boolean);
}
const hammerRoundId = options => hammerRoundIds(options)[0] || null;

function recordHammerPrRound(rootDir, identity, options) {
  const roundId = hammerRoundId(options);
  if (!roundId) return;
  try {
    recordPrRound(rootDir, { domainId: identity?.domainId, repo: identity?.repo, prNumber: identity?.prNumber, roundId,
      kind: PR_ROUND_KINDS.HAMMER, headSha: options.headSha || null, source: 'ama-closer',
      launchRequestId: normalizeKey(options.launchRequestId) || null,
      recordedAt: options.now || undefined });
  } catch (err) {
    console.warn(`[hammer-retry-cap] pr_round_ledger_record_failed ${identity?.repo}#${identity?.prNumber}: ${err?.message || err}`);
  }
}

function voidHammerPrRound(rootDir, identity, options, result, reason) {
  if (!result?.refunded) return result;
  voidHammerPrRoundIds(rootDir, identity, options, reason);
  return result;
}

function voidHammerPrRoundIds(rootDir, identity, options, reason) {
  try {
    const launch = normalizeKey(options?.launchRequestId);
    const ids = new Set(hammerRoundIds(options));
    for (const entry of readPrRoundLedger(rootDir, identity)) {
      if (launch && entry.kind === PR_ROUND_KINDS.HAMMER && entry.launchRequestId === launch) ids.add(entry.roundId);
    }
    for (const roundId of ids) {
      voidPrRound(rootDir, { domainId: identity?.domainId, repo: identity?.repo, prNumber: identity?.prNumber, roundId, reason });
    }
  } catch (err) {
    console.warn(`[hammer-retry-cap] pr_round_ledger_void_failed ${identity?.repo}#${identity?.prNumber}: ${err?.message || err}`);
  }
}

export function recordHammerRetryDispatch(rootDir, identity, options = {}) {
  const result = mutateHammerLedger(rootDir, identity, () => recordHammerRetryDispatchUnlocked(rootDir, identity, options));
  recordHammerPrRound(rootDir, identity, options);
  return result;
}

// Safety-stop repair spends the existing budget before submission. An uncertain
// submission keeps its charge; it must never mint a second attempt after a crash.
export function reserveHammerRepairDispatch(rootDir, identity, options) {
  const reserved = mutateHammerLedger(rootDir, identity, () => {
    const ledger = readHammerRetryCapLedger(rootDir, identity);
    if (ledger?.__corrupt) throw new Error('corrupt hammer retry ledger');
    if (ledger?.chargedDispatchKeys?.includes(options.dispatchKey)) return false;
    if (evaluateHammerRetryCap(ledger, options).capExhausted) return false;
    const charged = recordHammerRetryDispatchUnlocked(rootDir, identity, options);
    if (options.refusal) {
      writeHammerRetryCapLedger(rootDir, identity, { ...charged,
        stopRepairReservations: { ...charged.stopRepairReservations, [options.dispatchKey]: {
          headSha: options.headSha, refusal: options.refusal,
        } } });
    }
    return true;
  });
  if (reserved) recordHammerPrRound(rootDir, identity, options);
  return reserved;
}

export function markHammerRetryCapExhausted(rootDir, identity, options = {}) {
  return mutateHammerLedger(rootDir, identity, () => markHammerRetryCapExhaustedUnlocked(rootDir, identity, options));
}

export function refundHammerRetryDispatch(rootDir, identity, options = {}) {
  return mutateHammerLedger(rootDir, identity, () => refundHammerRetryDispatchUnlocked(rootDir, identity, options));
}

export function refundUnexecutedHammerDispatch(rootDir, identity, options = {}) {
  return voidHammerPrRound(rootDir, identity, options,
    mutateHammerLedger(rootDir, identity, () => refundUnexecutedHammerDispatchUnlocked(rootDir, identity, options)),
    'hammer-dispatch-unexecuted');
}

/**
 * HOSTRESTARTROUNDVOID-01: void a closer whose launch the orchestrator settled
 * with a non-charging terminal class (`worker_lost_to_host_restart`). Its PR
 * round is voided through the round ledger's void path and its retry-cap charge
 * is given back in full. Every other terminal class is untouched and stays
 * charged. Idempotent per charge; the round void is idempotent per round id.
 *
 * @returns {{ voided: boolean, refunded: boolean, reason: string }}
 *   `voided` requires a successful refund or a durable receipt for this charge;
 *   `refunded` says this call gave back the charge (false on a re-observation).
 */
export function voidHostRestartLostHammerDispatch(rootDir, identity, options = {}) {
  if (!isVoidTerminalClass(options.terminalClass)) {
    return { voided: false, refunded: false, reason: 'charging-terminal-class' };
  }
  const result = mutateHammerLedger(rootDir, identity, () => voidHostRestartChargeUnlocked(rootDir, identity, options));
  if (!result.refunded && !result.receipt) {
    return { voided: false, refunded: false, reason: result.reason };
  }
  voidHammerPrRoundIds(rootDir, identity, options, options.terminalClass);
  return { voided: true, refunded: result.refunded === true, reason: result.reason };
}

// HAMSELFERRORS-01: refund only the recorded charged launch, atomically.
// INCONCLUSIVERETRY-01b: a harness fault never spends PR adjudication budget,
// however often it repeats. The owned retry record (closer-inconclusive-retry)
// paces retries with backoff and surfaces them once; this ledger keeps a
// bounded receipt list per head for idempotency.
const SELF_ERROR_RECEIPTS_PER_HEAD = 32;
export function refundCloserSelfError(rootDir, identity, { jobKey, headSha, launchRequestId, now } = {}) {
  return mutateHammerLedger(rootDir, identity, () => {
    const ledger = readHammerRetryCapLedger(rootDir, identity);
    if (!ledger || ledger.__corrupt || ledger.jobKey !== jobKey || !headSha || !launchRequestId) {
      return { refunded: false, reason: 'identity-mismatch' };
    }
    const launches = ledger.selfErrorRefunds?.[headSha] || [];
    if (launches.includes(launchRequestId)) return { refunded: false, reason: 'already-refunded' };
    const charge = Object.values(ledger.dispatchCharges || {}).find(value =>
      value.launchRequestId === launchRequestId && value.headSha === headSha && value.jobKey === jobKey);
    if (!charge || Object.values(charge.refundedBudgets || {}).some(Boolean)) {
      return { refunded: false, reason: 'no-unrefunded-charge' };
    }
    const updated = [...launches, launchRequestId].slice(-SELF_ERROR_RECEIPTS_PER_HEAD);
    const down = value => Math.max(0, Number(value || 0) - 1);
    const doc = { ...ledger, attemptCount: down(ledger.attemptCount),
      lifetimeAttemptCount: down(ledger.lifetimeAttemptCount),
      targetAttemptCount: ledger.targetRemediationSha === headSha
        ? down(ledger.targetAttemptCount) : ledger.targetAttemptCount,
      unexecutedLaunchRequestIds: [...(ledger.unexecutedLaunchRequestIds || []), launchRequestId],
      suppressed: false, targetSuppressed: false, lifetimeSuppressed: false,
      updatedAt: now || ledger.updatedAt,
      selfErrorRefunds: { ...ledger.selfErrorRefunds, [headSha]: updated } };
    creditHammerDispatchBudgets(doc, launchRequestId, { pr: true,
      head: ledger.targetRemediationSha === headSha, lifetime: true });
    writeHammerRetryCapLedger(rootDir, identity, doc);
    return { refunded: true, reason: 'closer-self-error' };
  });
}

// One repair per PR, durable across head/series changes. This repairs invalid
// dispatch inputs; it does not assert that the quota-killed worker did no work.
// Keep the lifetime ceiling charged, so repeated infrastructure failures still
// stop. Only the PR/head retry budgets receive this bounded credit.
export function refundMissingPhaseInputsDispatch(rootDir, identity, { launchRequestId, now } = {}) {
  return mutateHammerLedger(rootDir, identity, () => {
    const ledger = readHammerRetryCapLedger(rootDir, identity);
    if (!ledger || ledger.__corrupt) return { refunded: false, reason: 'no-ledger' };
    if (ledger.phaseInputsReplacement) return {
      refunded: false, reason: ledger.phaseInputsReplacement.launchRequestId === launchRequestId
        ? 'already-refunded' : 'phase-inputs-replacement-exhausted',
    };
    const charge = Object.values(ledger.dispatchCharges || {}).find(value => value.launchRequestId === launchRequestId);
    if (!charge || ![ledger.attemptCount, ledger.targetAttemptCount, ledger.lifetimeAttemptCount]
      .every(value => Number.isSafeInteger(value) && value >= 0)) {
      return { refunded: false, reason: 'charge-unproven' };
    }
    const pr = ledger.jobKey === charge.jobKey && !charge.refundedBudgets?.pr;
    const head = ledger.targetRemediationSha === charge.headSha
      && ledger.targetChargeEpoch === charge.targetEpoch && !charge.refundedBudgets?.head;
    const doc = { ...ledger,
      ...(pr ? { attemptCount: Math.max(0, ledger.attemptCount - 1), suppressed: false } : {}),
      ...(head ? { targetAttemptCount: Math.max(0, ledger.targetAttemptCount - 1), targetSuppressed: false } : {}),
      phaseInputsReplacement: { launchRequestId, refundedAt: now, budgets: { pr, head } },
    };
    creditHammerDispatchBudgets(doc, launchRequestId, { pr, head });
    writeHammerRetryCapLedger(rootDir, identity, doc);
    return { refunded: true, reason: 'phase-inputs-replacement' };
  });
}

export function grantTransientHammerRetry(rootDir, identity, options = {}) {
  return mutateHammerLedger(rootDir, identity, () => grantTransientHammerRetryUnlocked(rootDir, identity, options));
}

export function deferHammerRetryDispatch(rootDir, identity, options = {}) {
  return mutateHammerLedger(rootDir, identity, () => deferHammerRetryDispatchUnlocked(rootDir, identity, options));
}

// Only a real dispatch proves the closer worked a head. The suppression writer
// also appends to dispatchHeads/lastDispatchedHeadSha and stamps
// suppressedHeadSha, so those fields cannot tell a dispatched head from one
// that was merely refused. Dispatch charges (every launch-bound dispatch) and
// closerDispatchedHeads (written only by the dispatch recorder) can.
function closerWasDispatchedForHead(ledger, head) {
  const charged = Object.values(ledger.dispatchCharges || {})
    .some(charge => normalizeKey(charge?.headSha) === head);
  const recorded = Array.isArray(ledger.closerDispatchedHeads)
    && ledger.closerDispatchedHeads.some(value => normalizeKey(value) === head);
  return charged || recorded;
}

// CLOSERPROOF-01: a retry-cap series belongs to the heads the closer authored.
// A head the closer did not author (no authenticated hammer edge ends at it;
// for example another worker rebased the hammer's commit) does not inherit the
// series exhaustion recorded for an earlier head: it gets the normal series
// budget. Trailers and author fields are not consulted; only the shared
// attestation proof decides. The lifetime count and lifetime suppression are
// never touched, so the per-PR ceiling still bounds every head. Each head
// resets at most once (`nonCloserHeadResets` survives every later write), and a
// closer push on the same attested chain never resets. Unknown proof, a proof
// anchored elsewhere, a head the hammer was dispatched for, a corrupt ledger or
// nothing spent all leave the ledger unchanged.
// REBASETRAILER-01: `headProducer` is the shared head-producer classification
// (`getHeadCloserCommitSuppression`) that also decides the watcher's review
// refresh. A head that classifier calls closer-produced never resets here, so
// the refresh and the series cannot disagree about the same head.
export function resetHammerSeriesForNonCloserHead(rootDir, identity, {
  jobKey, headSha, headProof, headProducer, now,
} = {}) {
  const refuse = reason => ({ reset: false, reason });
  const head = normalizeKey(headSha);
  const anchor = normalizeKey(jobKey);
  if (hammerHeadOwnership(headProducer, headSha)) return refuse('closer-produced-head');
  if (!head || !anchor || !headProof || headProof.proven === true
    || headProof.reason !== 'hammer-app-attestation-missing'
    || headProof.currentHeadHammerAttested !== false
    || normalizeKey(headProof.currentHead) !== head || normalizeKey(headProof.reviewedHead) !== anchor) {
    return refuse('closer-authorship-not-disproven');
  }
  const unchanged = ledger => {
    if (!ledger) return 'no-ledger';
    if (ledger.__corrupt) return 'corrupt-ledger';
    if (normalizeKey(ledger.jobKey) !== anchor) return 'series-anchor-mismatch';
    if (ledger.lifetimeSuppressed) return 'lifetime-suppressed';
    if (ledger.nonCloserHeadResets?.[head]) return 'already-reset';
    if (closerWasDispatchedForHead(ledger, head)) return 'closer-dispatched-head';
    if (!ledger.suppressed && !(Number(ledger.attemptCount) > 0)) return 'series-unspent';
    return null;
  };
  // Avoid the writer lock on every observation of an untouched head.
  const observed = unchanged(readHammerRetryCapLedger(rootDir, identity));
  if (observed) return refuse(observed);
  return mutateHammerLedger(rootDir, identity, () => {
    const ledger = readHammerRetryCapLedger(rootDir, identity);
    const reason = unchanged(ledger);
    if (reason) return refuse(reason);
    const at = now || new Date().toISOString();
    const receipt = { resetAt: at, jobKey: anchor, reason: headProof.reason,
      priorAttemptCount: Math.max(0, Number(ledger.attemptCount) || 0), priorSuppressed: Boolean(ledger.suppressed),
      priorSuppressedHeadSha: normalizeKey(ledger.suppressedHeadSha) };
    const doc = { ...ledger,
      // Legacy ledgers derive the lifetime count from attemptCount; persist the
      // effective value first so clearing the series never refunds lifetime budget.
      lifetimeAttemptCount: sanitizeLifetimeCount(ledger.lifetimeAttemptCount ?? ledger.attemptCount),
      attemptCount: 0,
      dispatchHeads: [],
      closerDispatchedHeads: [],
      suppressed: false,
      suppressionState: ledger.targetSuppressed ? ledger.suppressionState : null,
      suppressedJobKey: null,
      suppressedHeadSha: null,
      suppressedAttemptCount: null,
      alertedAt: null,
      nonCloserHeadResets: { ...ledger.nonCloserHeadResets, [head]: receipt },
      updatedAt: at,
    };
    // Refunded exits belong to the series, like attemptCount.
    delete doc.retryable;
    delete doc.retryableLaunchRequestIds;
    writeHammerRetryCapLedger(rootDir, identity, doc);
    return { reset: true, reason: 'non-closer-head', receipt };
  });
}

export function withLockedHammerRetryCapLedger(rootDir, identity, read) {
  return mutateHammerLedger(rootDir, identity, () => {
    const ledger = readHammerRetryCapLedger(rootDir, identity);
    return read(ledger && !ledger.__corrupt ? ledger : null);
  });
}

// Shared by sibling hold-stop refunds: the updater and verified atomic write
// both execute under the same PR-scoped fence as dispatch/refund writers.
export function updateHammerRetryCapLedger(rootDir, identity, update) {
  return withLockedHammerRetryCapLedger(rootDir, identity, ledger => {
    if (!ledger) return false;
    const doc = update(ledger);
    if (!doc) return false;
    writeHammerRetryCapLedger(rootDir, identity, doc);
    return true;
  });
}

// Repair reservation and budget re-arm share the dispatch/refund fence. Keep
// confirmed charge identities and the old counters in the epoch's audit.
export function mutateRepairEpochs(rootDir, identity, update, { shouldWrite = () => true } = {}) {
  return mutateHammerLedger(rootDir, identity, () => {
    const ledger = readHammerRetryCapLedger(rootDir, identity);
    if (ledger?.__corrupt) throw new Error('repair ledger unreadable');
    const doc = ledger || { repo: identity.repo, prNumber: identity.prNumber,
      attemptCount: 0, lifetimeAttemptCount: 0, targetAttemptCount: 0 };
    const result = update(doc);
    if (shouldWrite(result)) writeHammerRetryCapLedger(rootDir, identity, doc);
    return result;
  });
}

// APPROVALREARM-01: one extra admission per exact head, independent of spent
// retry budgets. Charges remain intact; a confirmed launch consumes the grant.
export function rearmOperatorApprovedCloser(rootDir, identity, {
  jobKey, headSha, stop, prMetadata, now,
  lifetimeDispatchCeiling = HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES,
} = {}) {
  if (normalizeHammerLifetimeDispatchCeiling(lifetimeDispatchCeiling) === 0) return { granted: false };
  if (!awaitedOperatorLabelsApplied(stop, prMetadata, headSha)) return { granted: false };
  // Avoid taking the writer lock on every approved poll. Recheck under lock
  // below so concurrent first grants still serialize.
  if (readHammerRetryCapLedger(rootDir, identity)?.operatorApprovalRearms?.[headSha]) return { granted: false };
  return mutateHammerLedger(rootDir, identity, () => {
    const ledger = readHammerRetryCapLedger(rootDir, identity);
    if (!ledger || ledger.__corrupt || !normalizeKey(jobKey) || ledger.jobKey !== jobKey
      || ledger.lastDispatchedHeadSha !== headSha) return { granted: false };
    if (![ledger.attemptCount, ledger.lifetimeAttemptCount ?? ledger.attemptCount,
      ledger.targetAttemptCount ?? 0].every(count => Number.isSafeInteger(count) && count >= 0)) return { granted: false };
    if (ledger.operatorApprovalRearms?.[headSha]) return { granted: false };
    if (!evaluateHammerRetryCap(ledger, { jobKey, headSha, lifetimeDispatchCeiling }).capExhausted) return { granted: false };
    const receipt = { state: 'pending', reason: 'operator-approval-applied', jobKey,
      stopKey: stop.stopKey, awaitedInputs: operatorLabelInputs(stop.refusal || stop),
      grantedAt: now || new Date().toISOString() };
    writeHammerRetryCapLedger(rootDir, identity, { ...ledger,
      operatorApprovalRearms: { ...ledger.operatorApprovalRearms, [headSha]: receipt } });
    return { granted: true, reason: receipt.reason };
  });
}

// CLOSERREARM-01: a spent closer budget is a count of attempts made by one
// version of the closer's code. When the running revision differs from the one
// on every charge that spent it, grant exactly one more attempt for the head. A
// charge with no recorded revision predates this record, proves nothing and
// re-arms nothing. The receipt is permanent and keyed by (head, revision), so
// the same revision never re-arms a head twice. The lifetime ceiling still
// stops it, and a head change keeps the existing reset rules because the key
// names the head.
export function rearmClosureOnCloserRevision(rootDir, identity, {
  jobKey, headSha, closerRevision = REVIEW_SERVICE_REVISION, now,
  lifetimeDispatchCeiling = HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES,
} = {}) {
  const refuse = reason => ({ granted: false, reason });
  const key = closerRevisionRearmKey(headSha, closerRevision);
  const job = normalizeKey(jobKey);
  if (!key || !job) return refuse('revision-or-head-unknown');
  if (normalizeHammerLifetimeDispatchCeiling(lifetimeDispatchCeiling) === 0) return refuse('lifetime-ceiling-reached');
  const head = normalizeKey(headSha);
  const revision = normalizeKey(closerRevision);
  const assess = ledger => {
    if (!ledger || ledger.__corrupt || normalizeKey(ledger.jobKey) !== job) return refuse('no-series');
    if (![ledger.attemptCount, ledger.lifetimeAttemptCount ?? ledger.attemptCount,
      ledger.targetAttemptCount ?? 0].every(count => Number.isSafeInteger(count) && count >= 0)) return refuse('invalid-counters');
    if (ledger.closerRevisionRearms?.[key]) return refuse('already-rearmed');
    const decision = evaluateHammerRetryCap(ledger, { jobKey, headSha, lifetimeDispatchCeiling, closerRevision });
    if (decision.lifetimeCapExhausted) return refuse('lifetime-ceiling-reached');
    if (!decision.capExhausted) return refuse('cap-not-exhausted');
    // A partial refund can leave the charge active in one of the two budgets.
    const spent = Object.values(ledger.dispatchCharges || {}).filter(charge =>
      (charge?.jobKey === job && !charge.refundedBudgets?.pr)
      || (ledger.targetRemediationSha === head && charge?.headSha === head && ledger.targetChargeEpoch
        && charge.targetEpoch === ledger.targetChargeEpoch && !charge.refundedBudgets?.head));
    if (!spent.length || spent.some(charge => !normalizeKey(charge.closerRevision))) return refuse('revision-unrecorded');
    if (spent.some(charge => normalizeKey(charge.closerRevision) === revision)) return refuse('same-revision');
    return { granted: true, spentRevisions: [...new Set(spent.map(charge => normalizeKey(charge.closerRevision)))] };
  };
  // Only grant candidates need a writer lock. Recheck against the locked read.
  const observed = assess(readHammerRetryCapLedger(rootDir, identity));
  if (!observed.granted) return observed;
  return mutateHammerLedger(rootDir, identity, () => {
    const ledger = readHammerRetryCapLedger(rootDir, identity);
    const eligibility = assess(ledger);
    if (!eligibility.granted) return eligibility;
    const receipt = { state: 'pending', reason: CLOSER_REVISION_REARM_REASON, jobKey: job, headSha: head,
      closerRevision: revision, spentRevisions: eligibility.spentRevisions, grantedAt: now || new Date().toISOString() };
    writeHammerRetryCapLedger(rootDir, identity, { ...ledger,
      closerRevisionRearms: { ...ledger.closerRevisionRearms, [key]: receipt } });
    return { granted: true, reason: receipt.reason };
  });
}

// CLOSERREARM-02: the lifetime ceiling is also a count of attempts made by
// closer code. When it is spent and the running revision differs from the one on
// every charge that counts toward it, grant one more attempt for the PR. The
// receipt is permanent and keyed by (PR, revision) in the same table, so head
// churn cannot multiply it and the same revision never re-arms the PR twice. A
// head covered by a consumed lifetime grant cannot re-arm until it changes.
// A later revision can replace an unspent grant. A charge with
// no recorded revision, or a counted charge with no record, proves nothing and
// re-arms nothing. The charge that spends the grant is made under the running
// revision and re-binds every cap; the ceiling itself is never changed.
export function rearmLifetimeOnCloserRevision(rootDir, identity, {
  jobKey = null, headSha, closerRevision = REVIEW_SERVICE_REVISION, now,
  lifetimeDispatchCeiling = HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES,
} = {}) {
  const refuse = reason => ({ granted: false, reason });
  const key = closerRevisionLifetimeRearmKey(closerRevision);
  const head = normalizeKey(headSha);
  if (!key || !head) return refuse('revision-or-head-unknown');
  if (normalizeHammerLifetimeDispatchCeiling(lifetimeDispatchCeiling) === 0) return refuse('lifetime-ceiling-reached');
  const revision = normalizeKey(closerRevision);
  const assess = ledger => {
    if (!ledger || ledger.__corrupt) return refuse('no-series');
    if (![ledger.attemptCount, ledger.lifetimeAttemptCount ?? ledger.attemptCount,
      ledger.targetAttemptCount ?? 0].every(count => Number.isSafeInteger(count) && count >= 0)) return refuse('invalid-counters');
    if (ledger.closerRevisionRearms?.[key]) return refuse('already-rearmed');
    const decision = evaluateHammerRetryCap(ledger, { jobKey: jobKey || ledger.jobKey, headSha, lifetimeDispatchCeiling, closerRevision });
    if (!decision.lifetimeCapExhausted) return refuse('lifetime-not-exhausted');
    const spent = Object.values(ledger.dispatchCharges || {}).filter(charge => charge?.refundedBudgets?.lifetime !== true);
    if (!spent.length || spent.length !== (ledger.lifetimeAttemptCount ?? ledger.attemptCount)
      || spent.some(charge => !normalizeKey(charge?.closerRevision))) return refuse('revision-unrecorded');
    if (spent.some(charge => normalizeKey(charge.closerRevision) === revision)) return refuse('same-revision');
    if (lifetimeRearmCoversHead(ledger, head)) return refuse('same-head');
    return { granted: true, spentRevisions: [...new Set(spent.map(charge => normalizeKey(charge.closerRevision)))].sort() };
  };
  const observed = assess(readHammerRetryCapLedger(rootDir, identity));
  if (!observed.granted) return observed;
  return mutateHammerLedger(rootDir, identity, () => {
    const ledger = readHammerRetryCapLedger(rootDir, identity);
    const eligibility = assess(ledger);
    if (!eligibility.granted) return eligibility;
    const revisedAt = now || new Date().toISOString();
    const rearms = { ...ledger.closerRevisionRearms };
    for (const [priorKey, prior] of Object.entries(rearms)) {
      if (prior?.scope === 'lifetime' && prior.state === 'pending') {
        rearms[priorKey] = { ...prior, state: 'superseded', supersededBy: revision, supersededAt: revisedAt };
      }
    }
    const receipt = { state: 'pending', scope: 'lifetime', reason: CLOSER_REVISION_REARM_REASON, headSha: head,
      jobKey: normalizeKey(jobKey) || normalizeKey(ledger.jobKey) || null, closerRevision: revision,
      spentRevisions: eligibility.spentRevisions, grantedAt: revisedAt };
    writeHammerRetryCapLedger(rootDir, identity, { ...ledger, closerRevisionRearms: { ...rearms, [key]: receipt } });
    return { granted: true, reason: receipt.reason };
  });
}

// The one grant every entry point makes before it reads the cap: the per-head
// retry re-arm, then the lifetime re-arm when the ceiling is what is spent.
export function rearmCloserRevisionBudgets(rootDir, identity, options = {}) {
  const head = rearmClosureOnCloserRevision(rootDir, identity, options);
  if (head.granted) return head;
  // A fresh reviewed head restarts the series but never the lifetime, so the
  // lifetime grant is assessed whatever the per-head refusal was. It reads
  // without the writer lock unless the lifetime is spent and a grant is possible.
  const lifetime = rearmLifetimeOnCloserRevision(rootDir, identity, options);
  return ['lifetime-not-exhausted', 'no-series'].includes(lifetime.reason) ? head : lifetime;
}
