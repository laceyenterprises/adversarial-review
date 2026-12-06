// No-progress lane — a bounded, per-(repo, pr, head) backoff for PRs the poll
// loop re-walks every tick without ever advancing them.
//
// Why this exists (WPS-01, confirmed incident: agent-os#5915 got NO first review
// for 30+ minutes):
//   Three PRs (#5908/#5909/#5911) sat in `posted` with a `stale-review-head`
//   gate. Every tick, each one ran its full posted-review handler: gate
//   projection → AMA closer eligibility → auto-hammer terminal remediation →
//   "retained ownership". Every component was CORRECT — the hammer was right
//   that they needed remediation, right to refuse merging over a blocking
//   verdict, and `closer-commit-identity` was right to suppress a re-review.
//   The composition made the tick unbounded, so the NEXT tick's discovery never
//   ran, and a brand-new PR was never even seen: zero watcher log lines, zero
//   `reviews.db` rows. 72 of the last 400 log lines belonged to those three PRs;
//   0 belonged to the PR waiting for a first look.
//
// This module is the "stop re-walking what cannot move" half of the fix. It is a
// deliberate extension of the idea already proven in `ama-retain-loop-cap.mjs`:
// a per-head ledger that counts consecutive no-progress ticks and resets on a
// new head. The difference is the consequence. The retain cap ESCALATES to
// `AWAIT_OPERATOR_ACTION` for one specific AMA reason (`not-eligible`); this lane
// is reason-agnostic and DEMOTES — after K consecutive ticks that produced no
// observable state change, the PR is walked on an exponentially-spaced schedule
// instead of every tick, freeing the loop for PRs that can still move.
//
// Three properties this deliberately preserves:
//
//   1. Nothing is weakened. The lane never changes what a handler decides, only
//      how often it is asked. The auto-hammer eligibility decision, the
//      blocking-findings hard stop, and `closer-commit-identity` auto-refresh
//      suppression all still run, verbatim, whenever the PR is due.
//   2. Nothing is dropped. The backoff is capped at `maxBackoffTicks`, so a
//      demoted PR is still re-walked on a bounded cadence while it remains open.
//      There is no terminal "give up" state, and every skip writes an
//      operator-visible log line plus a ledger file under
//      `data/watcher-no-progress-lane/`; merge/close cleanup removes that
//      per-PR ledger once no future walk is possible.
//   3. Progress always wins. Any observable change — a new head, a status
//      transition, a new attempt, a merge — resets the series to `active`
//      immediately, so a PR that starts moving is never held back a single tick.
//
// "Progress" is measured by fingerprint, not by asking the handler. A handler
// that returns cleanly having decided "retain ownership, nothing to do" is
// indistinguishable at the call site from one that dispatched real work; only
// the resulting review-state row tells the truth. `subjectProgressFingerprint`
// is that truth: if it is byte-identical to the previous tick's, the tick did
// nothing for this PR.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { setImmediate as setImmediatePromise } from 'node:timers/promises';

import { writeFileAtomic } from './atomic-write.mjs';

// Consecutive no-progress ticks tolerated before a PR is demoted to the slow
// lane. Matches `AMA_RETAIN_LOOP_CAP`'s default of 3 on purpose: both answer the
// same question ("how many identical ticks before we accept this is not moving
// on its own?") and an operator reading two different numbers for the same
// judgement would reasonably assume one of them was wrong.
export const DEFAULT_NO_PROGRESS_LANE_CAP = 3;
export const DEFAULT_NO_PROGRESS_STALLED_EVENT_TICKS = DEFAULT_NO_PROGRESS_LANE_CAP;

// Ceiling on the backoff, in ticks. At the production 5m poll interval, 12 ticks
// is one hour — the longest a genuinely-wedged PR can go unlooked-at. The cap is
// what makes this a LANE and not a drop: growth is exponential but bounded, so
// the PR is guaranteed to be re-walked at least hourly no matter how long it has
// been stuck.
export const DEFAULT_NO_PROGRESS_MAX_BACKOFF_TICKS = 12;
export const DEFAULT_OPERATOR_BLOCKED_REWALK_TICKS = 3;

// LANESTARVE-01. Absolute ceiling on consecutive skipped ticks, independent of
// whatever `backoffTicks` computes. `backoffTicksFor` is already clamped to
// `maxBackoffTicks`, so with the shipped defaults this is a belt-and-braces
// bound — but it is the bound an operator can reason about without reading the
// exponent, and it holds even if a caller passes a larger `maxBackoffTicks`. A
// PR in the slow lane is re-walked at least this often, always.
export const DEFAULT_NO_PROGRESS_REWALK_CEILING_TICKS = DEFAULT_NO_PROGRESS_MAX_BACKOFF_TICKS;

// LANESTARVE-01. How many times a handler-decision change may reset the series
// on the SAME head before the lane stops honouring it.
//
// `subjectProgressFingerprint` is deliberately narrow: it covers only the review
// -state fields the watcher itself writes. But the merge decision depends on
// inputs the watcher does NOT write — CI conclusion, mergeability, the AMA
// closer lease, hammer dispatch status. When one of those flips, the PR becomes
// advanceable and the review row does not change by so much as a byte, so the
// lane goes on counting no-progress ticks against a PR that is now ready to
// merge and keeps it deferred for up to a full backoff window.
//
// The handler already reports those inputs back to us as stable gate/closure
// reason slugs. Treating a CHANGE in that reason set as evidence the world
// moved is what stops deferral from being self-reinforcing. The cap is what
// stops a flapping reason set from pinning a PR in the active lane forever and
// recreating the WPS-01 unbounded-phase outage: after this many decision-only
// resets on one head, only real review-state progress (or a new head) counts.
export const DEFAULT_NO_PROGRESS_DECISION_RESET_CAP = 5;
export const DEFAULT_OPERATOR_BLOCKED_ALERT_NO_PROGRESS_TICKS = 6;

const NO_PROGRESS_LANE_SCHEMA_VERSION = 1;
const STALLED_EVENT_SCHEMA_VERSION = 1;
const STARVED_SLOW_LANE_PROMOTION_ID = 'rvhand-10-starved-slow-lane-recovery';
const MAX_PROMOTION_HISTORY_ENTRIES = 10;

export const LANE_ACTIVE = 'active';
export const LANE_SLOW = 'slow';
export const LANE_OPERATOR_BLOCKED = 'operator-blocked';

export const PROGRESS_CLASS_SELF_RESOLVING = 'self-resolving';
export const PROGRESS_CLASS_OPERATOR_DECISION_REQUIRED = 'operator-decision-required';

function noProgressLaneDir(rootDir) {
  return join(rootDir, 'data', 'watcher-no-progress-lane');
}

function noProgressLaneQuarantineDir(rootDir) {
  return join(noProgressLaneDir(rootDir), 'quarantine');
}

function sanitizePathSegment(value) {
  return String(value ?? '').replace(/[^A-Za-z0-9._-]/g, '-');
}

export function noProgressLaneFilePath(rootDir, { repo, prNumber } = {}) {
  const safeRepo = sanitizePathSegment(String(repo ?? '').replace(/\//g, '__'));
  // Keyed on (repo, pr); the head lives INSIDE the doc so a new head resets the
  // series without leaking one file per head — same shape as
  // `amaRetainLoopCapFilePath`.
  return join(noProgressLaneDir(rootDir), `${safeRepo}-pr-${Number(prNumber)}.json`);
}

function quarantineNoProgressLaneLedger(rootDir, filePath, error, {
  now,
  logger = console,
  mkdirSyncImpl = mkdirSync,
  renameSyncImpl = renameSync,
} = {}) {
  const dir = noProgressLaneQuarantineDir(rootDir);
  mkdirSyncImpl(dir, { recursive: true });
  const stamp = sanitizePathSegment(now || new Date().toISOString());
  const originalName = basename(filePath);
  let quarantinedPath = join(dir, `${stamp}-${originalName}`);
  for (let attempt = 1; existsSync(quarantinedPath) && attempt < 1000; attempt += 1) {
    quarantinedPath = join(dir, `${stamp}-${attempt}-${originalName}`);
  }
  try {
    renameSyncImpl(filePath, quarantinedPath);
  } catch (renameError) {
    if (renameError?.code === 'ENOENT') return null;
    throw renameError;
  }
  logger?.warn?.(
    `[watcher] no-progress lane: quarantined corrupt ledger during starvation recovery ` +
      `${filePath} -> ${quarantinedPath} (${error?.message || error})`,
  );
  return quarantinedPath;
}

function normalizeHead(value) {
  const str = String(value ?? '').trim();
  return str.length ? str : null;
}

function normalizeCount(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? Math.trunc(numeric) : 0;
}

function positiveIntOr(value, fallback) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? Math.trunc(numeric) : fallback;
}

function normalizeProgressClass(value) {
  return value === PROGRESS_CLASS_OPERATOR_DECISION_REQUIRED
    ? PROGRESS_CLASS_OPERATOR_DECISION_REQUIRED
    : PROGRESS_CLASS_SELF_RESOLVING;
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(Object(obj), key);
}

function operatorBlockedRewalkTicks(value) {
  return positiveIntOr(value, DEFAULT_OPERATOR_BLOCKED_REWALK_TICKS);
}

function normalizeReasonList(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((reason) => String(reason || '').trim())
    .filter(Boolean);
}

const MISSING_INPUT_REASON_PRIORITY = Object.freeze([
  'verdict-not-settled-success',
  'blocking-findings-unknown',
  'non-blocking-findings-unknown',
  'remediation-state-unknown',
  'remediation-pending',
  'blocking-findings-present',
  'non-blocking-findings-present',
  'stale-review-head',
  'ci-not-green',
  'pr-mergeability-unknown',
  'pr-not-mergeable',
  'branch-protection-missing-gate',
  'risk-class-not-permitted',
]);

export function chooseNoProgressMissingInput({
  reasons = [],
  value = null,
  fallback = 'review-state-unchanged',
} = {}) {
  const candidates = [
    ...normalizeReasonList(reasons),
    ...normalizeReasonList(value?.amaClosureResult?.reasons),
    ...normalizeReasonList(value?.gateDecision?.reasons),
  ];
  for (const preferred of MISSING_INPUT_REASON_PRIORITY) {
    if (candidates.includes(preferred)) return preferred;
  }
  return candidates[0] || fallback;
}

export function resolveNoProgressProducerState({
  missingInput,
  producerHints = null,
} = {}) {
  const hint = producerHints && typeof producerHints === 'object'
    ? producerHints[missingInput]
    : null;
  if (hint && typeof hint === 'object') {
    return {
      exists: hint.exists === false ? false : hint.exists === true ? true : null,
      reason: String(hint.reason || '').trim() || null,
      source: String(hint.source || '').trim() || null,
    };
  }
  if (missingInput === 'verdict-not-settled-success') {
    return {
      exists: true,
      reason: 'reviewer-auto-refresh-or-rereview-can-produce-verdict',
      source: 'default-verdict-producer',
    };
  }
  return { exists: null, reason: null, source: null };
}

export function buildNoProgressStalledEvent({
  identity,
  headSha,
  noProgressTicks,
  firstNoProgressAt = null,
  missingInput,
  producer,
  observedAt = null,
} = {}) {
  return {
    schemaVersion: STALLED_EVENT_SCHEMA_VERSION,
    event: 'adversarial_review.no_progress_stalled',
    repo: identity?.repo ?? null,
    pr: Number(identity?.prNumber),
    headSha: normalizeHead(headSha),
    noProgressTicks: normalizeCount(noProgressTicks),
    firstNoProgressAt: firstNoProgressAt || null,
    missingInput: String(missingInput || 'review-state-unchanged'),
    producer: {
      exists: producer?.exists === true ? true : producer?.exists === false ? false : null,
      reason: producer?.reason || null,
      source: producer?.source || null,
    },
    observedAt: observedAt || null,
  };
}

/**
 * Stable, order-independent fingerprint of everything about a review subject that
 * a productive tick could plausibly change. Two ticks producing the same
 * fingerprint made no observable progress on this PR.
 *
 * Deliberately narrow: only fields the watcher itself advances. It does NOT
 * include `labels_json` or `updated_at` — a label churned by an external actor
 * (or a timestamp that ticks on its own) would otherwise read as watcher
 * progress and keep an unadvanceable PR pinned in the active lane forever, which
 * is the exact failure this module exists to end.
 */
export function subjectProgressFingerprint(row, { headSha = null } = {}) {
  return JSON.stringify({
    head: normalizeHead(headSha),
    status: row?.review_status ?? null,
    prState: row?.pr_state ?? null,
    reviewerHead: row?.reviewer_head_sha ?? null,
    attempts: normalizeCount(row?.review_attempts),
    postedAt: row?.posted_at ?? null,
    failedAt: row?.failed_at ?? null,
    mergedAt: row?.merged_at ?? null,
  });
}

// Cap on how much of a decision fingerprint we keep. The reason vocabulary is a
// fixed set of slugs (`ci-not-green`, `pr-not-mergeable`, `stale-review-head`,
// `lease-not-held`, …), so this only ever truncates a pathological producer.
const MAX_DECISION_FINGERPRINT_SLUGS = 16;
const MAX_DECISION_FINGERPRINT_SLUG_LENGTH = 64;

function normalizeDecisionSlug(value) {
  const slug = String(value ?? '').trim().toLowerCase();
  if (!slug) return null;
  return slug.slice(0, MAX_DECISION_FINGERPRINT_SLUG_LENGTH);
}

/**
 * LANESTARVE-01. Order-independent fingerprint of the INPUTS the posted-review
 * handler used to decide it could not advance this PR, as reported back by the
 * handler itself.
 *
 * This is the second progress signal, and it exists because the first one is
 * blind in exactly the direction that matters for autonomous merge. A PR that is
 * `posted` + clean but waiting on CI reports `ci-not-green` every tick and never
 * touches its review row; when CI finally goes green the row STILL does not
 * change, so `subjectProgressFingerprint` sees nothing and the lane holds the PR
 * back for up to a full backoff window after it became mergeable. The reason set
 * is what changed, and the handler already hands it to us.
 *
 * Deliberately built only from enumerated slugs — never free text, timestamps,
 * SHAs, or counters. A fingerprint that churns on its own would keep every PR in
 * the active lane and recreate the unbounded posted-review phase WPS-01 fixed,
 * so anything that could churn without the world actually moving is excluded.
 *
 * Returns `null` when the handler reported nothing usable; a null fingerprint
 * never counts as a change, so an unreporting handler behaves exactly as before.
 */
export function handlerDecisionFingerprint(value, { daemonDeclineReason = null } = {}) {
  if (!value || typeof value !== 'object') return null;
  const slugs = new Set();
  const add = (raw) => {
    const slug = normalizeDecisionSlug(raw);
    if (slug) slugs.add(slug);
  };
  add(value.outcome);
  const selected = value.amaClosureResult?.nextAction || value.nextAction;
  add(selected?.action);
  add(selected?.actor);
  add(selected?.reason);
  add(value.gateDecision?.state);
  add(value.gateDecision?.reason);
  for (const reason of normalizeReasonList(value.gateDecision?.reasons)) add(reason);
  add(value.amaClosureResult?.reason);
  add(value.amaClosureResult?.namedReason);
  for (const reason of normalizeReasonList(value.amaClosureResult?.reasons)) add(reason);
  const closure = {
    row: normalizeDecisionSlug(selected?.row),
    action: normalizeDecisionSlug(selected?.action),
    reason: normalizeDecisionSlug(selected?.reason),
  };
  const daemonReason = normalizeDecisionSlug(value.amaClosureResult?.daemonCleanMerge?.reason);
  const storedDaemonDeclineReason = normalizeDecisionSlug(daemonDeclineReason);
  if (slugs.size === 0 && !closure.row && !daemonReason && !storedDaemonDeclineReason) return null;
  // Keep cause fields outside the bounded reason set: sorting/truncation must
  // never hide a closure row change or a daemon decline behind generic reasons.
  return JSON.stringify({ slugs: [...slugs].sort().slice(0, MAX_DECISION_FINGERPRINT_SLUGS),
    closure, daemonReason, storedDaemonDeclineReason });
}

// The stored decline can change between walks. Compare that cheap local signal
// before admission, without executing closure or granting any merge authority.
export function decisionFingerprintWithDaemonDecline(fingerprint, reason) {
  try {
    const prior = JSON.parse(fingerprint);
    if (!prior || Array.isArray(prior) || !hasOwn(prior, 'storedDaemonDeclineReason')) return null;
    return JSON.stringify({ ...prior, storedDaemonDeclineReason: normalizeDecisionSlug(reason) });
  } catch { return null; }
}

// CIWAITLANE-01. A CI wait has no actor the watcher must re-poll every tick, so
// it keeps the normal slow-lane backoff. A bounded pre-scheduling CI read that
// sees the wait's blocker cleared ends that backoff early, once per signal. An
// overdue wait stays with OWNERDEADLINE-01's deadline recovery, which reads this
// ledger's nextAction before admission.
export function isCiWaitNextAction(action) {
  return action?.action === 'wait-for-CI' && action?.actor === 'ci';
}

export function ciWaitNextActionFor(ledger, headSha) {
  const head = normalizeHead(headSha)?.toLowerCase();
  const action = ledger?.nextAction;
  return head && normalizeHead(ledger?.headSha)?.toLowerCase() === head
    && normalizeHead(action?.head)?.toLowerCase() === head && isCiWaitNextAction(action)
    ? action : null;
}

export function evaluateCiWaitAdmission(ledger, { headSha = null, ciSignal = null } = {}) {
  if (!ciWaitNextActionFor(ledger, headSha)) return null;
  return typeof ciSignal === 'string' && ciSignal && ciSignal !== ledger.ciWaitAdmittedSignal
    ? { reason: 'ci-wait-settled', ciSignal } : null;
}

// Remember the cleared signal that bought a walk, so one unchanged signal can
// never admit a demoted PR on every tick.
export function recordCiWaitAdmission(rootDir, identity, { headSha, ciSignal, now = null, logger = console } = {}) {
  const existing = readNoProgressLane(rootDir, identity, { logger });
  if (!ciWaitNextActionFor(existing, headSha) || typeof ciSignal !== 'string') return null;
  return writeLedger(rootDir, identity, { ...existing, ciWaitAdmittedSignal: ciSignal,
    updatedAt: now || existing.updatedAt || null });
}

export function readNoProgressLane(rootDir, identity, { logger = console } = {}) {
  const filePath = noProgressLaneFilePath(rootDir, identity);
  let raw;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (err) {
    // An absent ledger is the expected first-tick path. Any OTHER read error is
    // also treated as a fresh series: this lane only DEFERS work, so failing
    // toward "not yet demoted" costs at most one extra full-speed tick and can
    // never suppress a PR that should have been walked.
    if (err && err.code === 'ENOENT') return null;
    logger?.warn?.(
      `[watcher] no-progress lane: failed to read ledger ${filePath} ` +
        `(${err?.code || err?.message || 'unknown'}); treating as a fresh series`,
    );
    return null;
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    logger?.warn?.(
      `[watcher] no-progress lane: ledger ${filePath} is corrupt ` +
        `(${err?.message || 'parse error'}); treating as a fresh series`,
    );
    return null;
  }
}

export function clearNoProgressLane(rootDir, identity, { logger = console } = {}) {
  const filePath = noProgressLaneFilePath(rootDir, identity);
  if (!clearOperatorDecisionAlertState(rootDir, identity, { logger })) return false;
  try {
    rmSync(filePath, { force: true });
    return true;
  } catch (err) {
    logger?.warn?.(
      `[watcher] no-progress lane: failed to remove ledger ${filePath} ` +
        `(${err?.code || err?.message || 'unknown'})`,
    );
    return false;
  }
}

function writeLedger(rootDir, identity, doc) {
  mkdirSync(noProgressLaneDir(rootDir), { recursive: true });
  writeFileAtomic(noProgressLaneFilePath(rootDir, identity), `${JSON.stringify(doc, null, 2)}\n`);
  return doc;
}

// A lane the generation reset would leave behaviourally identical: nothing in it
// is current-series state. It is skipped, not removed. A removed lane would also
// drop the operator-decision alert debounce and the `lastRunAt` anchor that
// ownership recovery reads, so it is not equivalent to having no lane file.
function isNeutralLane(ledger) {
  return ledger.lane === LANE_ACTIVE
    && normalizeCount(ledger.noProgressTicks) === 0
    && normalizeCount(ledger.skippedTicks) === 0
    && normalizeCount(ledger.decisionResets) === 0
    && ledger.fingerprint == null && ledger.decisionFingerprint == null
    && ledger.firstNoProgressAt == null
    && ledger.stalledEvent == null && ledger.operatorReason == null && ledger.nextAction == null
    && ledger.hammerRouteActive !== true
    && ledger.progressClass === PROGRESS_CLASS_SELF_RESOLVING;
}

// Also used by live writes so a failed startup write cannot relabel old debt.
function resetLaneForGeneration(ledger, watcherGeneration, now) {
  if (!ledger || !watcherGeneration || isNeutralLane(ledger)) return ledger;
  if (ledger.watcherGeneration?.buildIdentity === watcherGeneration.buildIdentity
    && ledger.watcherGeneration?.configGeneration === watcherGeneration.configGeneration) return ledger;
  const resetAt = now || new Date().toISOString();
  const history = Array.isArray(ledger.generationHistory) ? ledger.generationHistory : [];
  const previous = { watcherGeneration: ledger.watcherGeneration ?? null, lane: ledger.lane,
    noProgressTicks: normalizeCount(ledger.noProgressTicks), skippedTicks: normalizeCount(ledger.skippedTicks),
    decisionResets: normalizeCount(ledger.decisionResets), firstNoProgressAt: ledger.firstNoProgressAt ?? null,
    resetAt };
  // A deploy is not a new operator blocker. Preserve the head/row debounce.
  const retained = { ...ledger };
  delete retained.stalledEvent;
  delete retained.operatorReason;
  delete retained.nextAction;
  return { ...retained, watcherGeneration,
    generationHistory: [...history, previous].slice(-MAX_PROMOTION_HISTORY_ENTRIES),
    generationResets: normalizeCount(ledger.generationResets) + 1,
    lane: LANE_ACTIVE, noProgressTicks: 0, skippedTicks: 0, decisionResets: 0,
    fingerprint: null, decisionFingerprint: null, firstNoProgressAt: null,
    progressClass: PROGRESS_CLASS_SELF_RESOLVING, hammerRouteActive: false, updatedAt: resetAt };
}

export function resetNoProgressLanesForGeneration(rootDir, watcherGeneration, {
  now = new Date().toISOString(), logger = console,
  readdirSyncImpl = readdirSync, writeLedgerImpl = writeLedger,
} = {}) {
  let entries;
  try { entries = readdirSyncImpl(noProgressLaneDir(rootDir), { withFileTypes: true }); }
  catch (error) {
    if (error.code !== 'ENOENT') logger?.warn?.(`[watcher] no-progress lane: generation reset could not list lanes: ${error.message}`);
    return 0;
  }
  let reset = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json') || entry.name.endsWith('.promotion.json')) continue;
    const filePath = join(noProgressLaneDir(rootDir), entry.name);
    let ledger;
    try { ledger = JSON.parse(readFileSync(filePath, 'utf8')); }
    catch (error) {
      logger?.warn?.(`[watcher] no-progress lane: generation reset could not read ${filePath}: ${error.message}`);
      continue;
    }
    if (!ledger?.repo || !Number.isInteger(ledger.prNumber) || !ledger.headSha) continue;
    const identity = { repo: ledger.repo, prNumber: ledger.prNumber };
    if (filePath !== noProgressLaneFilePath(rootDir, identity)) continue;
    const refreshed = resetLaneForGeneration(ledger, watcherGeneration, now);
    if (refreshed === ledger) continue;
    try {
      writeLedgerImpl(rootDir, identity, refreshed);
      reset += 1;
    } catch (error) {
      logger?.warn?.(`[watcher] no-progress lane: generation reset could not write ${filePath}: ${error.message}`);
    }
  }
  return reset;
}

// Incomplete/resource-limited walks still observed the local daemon park. Absorb
// that evidence without forgiving scheduling debt or claiming review progress.
export function recordNoProgressLaneDecisionObservation(rootDir, identity, {
  headSha, decisionFingerprint, watcherGeneration = null, now = null, logger = console,
} = {}) {
  const ledger = readNoProgressLane(rootDir, identity, { logger });
  if (!ledger || !normalizeHead(headSha) || ledger.headSha !== headSha) return null;
  const existing = resetLaneForGeneration(ledger, watcherGeneration, now);
  if (typeof decisionFingerprint !== 'string' || decisionFingerprint === existing.decisionFingerprint) return existing;
  const resets = normalizeCount(existing.decisionResets);
  if (resets < DEFAULT_NO_PROGRESS_DECISION_RESET_CAP) {
    clearOperatorDecisionAlertState(rootDir, identity, { logger });
  }
  return writeLedger(rootDir, identity, { ...existing, decisionFingerprint,
    decisionResets: resets + (resets < DEFAULT_NO_PROGRESS_DECISION_RESET_CAP ? 1 : 0),
    ...(watcherGeneration ? { watcherGeneration } : {}),
    updatedAt: now || existing.updatedAt });
}

function starvedPromotionMarkerPath(rootDir, promotionId = STARVED_SLOW_LANE_PROMOTION_ID) {
  return join(noProgressLaneDir(rootDir), `${sanitizePathSegment(promotionId)}.promotion.json`);
}

function promotionIdOf(entry) {
  return typeof entry?.promotionId === 'string' && entry.promotionId.length > 0
    ? entry.promotionId
    : null;
}

function promotionHistoryWith(doc, nextPromotion) {
  const history = Array.isArray(doc?.promotionHistory)
    ? doc.promotionHistory.filter((entry) => entry && typeof entry === 'object')
    : [];
  if (doc?.promotedFrom && typeof doc.promotedFrom === 'object') {
    const priorPromotionId = promotionIdOf(doc.promotedFrom);
    const alreadyRecorded = priorPromotionId
      ? history.some((entry) => promotionIdOf(entry) === priorPromotionId)
      : false;
    if (!alreadyRecorded) history.push(doc.promotedFrom);
  }
  history.push(nextPromotion);
  return history.slice(-MAX_PROMOTION_HISTORY_ENTRIES);
}

export async function promoteStarvedNoProgressLaneLedgers(rootDir, {
  promotionId = STARVED_SLOW_LANE_PROMOTION_ID,
  now = new Date().toISOString(),
  logger = console,
  mkdirSyncImpl = mkdirSync,
  readFileSyncImpl = readFileSync,
  renameSyncImpl = renameSync,
  writeFileAtomicImpl = writeFileAtomic,
  yieldEveryLedgers = 100,
  yieldImpl = setImmediatePromise,
} = {}) {
  const markerPath = starvedPromotionMarkerPath(rootDir, promotionId);
  if (existsSync(markerPath)) {
    return { attempted: false, promoted: 0, reason: 'already-promoted' };
  }

  const dir = noProgressLaneDir(rootDir);
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (err?.code === 'ENOENT') {
      try {
        mkdirSyncImpl(dir, { recursive: true });
        writeFileAtomicImpl(markerPath, `${JSON.stringify({
          schemaVersion: 1,
          promotionId,
          promoted: 0,
          promotedAt: now,
          reason: 'no-ledgers',
        }, null, 2)}\n`);
        return { attempted: true, promoted: 0, reason: 'no-ledgers' };
      } catch (writeErr) {
        logger?.warn?.(
          `[watcher] no-progress lane: failed to write starvation recovery marker ` +
            `${markerPath} (${writeErr?.message || writeErr})`,
        );
        return { attempted: false, promoted: 0, reason: 'marker-write-failed' };
      }
    }
    logger?.warn?.(
      `[watcher] no-progress lane: failed to list ledgers for starvation recovery ` +
        `(${err?.code || err?.message || 'unknown'})`,
    );
    return { attempted: false, promoted: 0, reason: 'list-failed' };
  }

  let promoted = 0;
  let previouslyPromoted = 0;
  let quarantined = 0;
  let hadReadErrors = false;
  let hadWriteErrors = false;
  const yieldEvery = positiveIntOr(yieldEveryLedgers, 100);
  const maybeYield = typeof yieldImpl === 'function' ? yieldImpl : setImmediatePromise;
  let scanned = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json') || entry.name.endsWith('.promotion.json')) {
      continue;
    }
    scanned += 1;
    if (scanned > 1 && (scanned - 1) % yieldEvery === 0) {
      await maybeYield();
    }
    const filePath = join(dir, entry.name);
    let doc = null;
    try {
      doc = JSON.parse(readFileSyncImpl(filePath, 'utf8'));
    } catch (err) {
      if (err?.code === 'ENOENT') continue;
      if (err instanceof SyntaxError) {
        try {
          const quarantinedPath = quarantineNoProgressLaneLedger(rootDir, filePath, err, {
            now,
            logger,
            mkdirSyncImpl,
            renameSyncImpl,
          });
          if (quarantinedPath) {
            quarantined += 1;
            continue;
          }
        } catch (quarantineErr) {
          logger?.warn?.(
            `[watcher] no-progress lane: failed to quarantine corrupt ledger during starvation recovery ` +
              `${filePath} (${quarantineErr?.message || quarantineErr})`,
          );
          hadReadErrors = true;
        }
      } else {
        logger?.warn?.(
          `[watcher] no-progress lane: transient read error during starvation recovery ` +
            `${filePath} (${err?.message || err})`,
        );
        hadReadErrors = true;
      }
      continue;
    }
    if (doc?.lane !== LANE_SLOW) {
      if (doc?.lane === LANE_ACTIVE && doc?.promotedFrom?.promotionId === promotionId) {
        previouslyPromoted += 1;
      }
      continue;
    }
    const promotedFrom = {
      lane: doc.lane,
      noProgressTicks: normalizeCount(doc.noProgressTicks),
      skippedTicks: normalizeCount(doc.skippedTicks),
      promotionId,
      promotedAt: now,
    };
    try {
      writeFileAtomicImpl(filePath, `${JSON.stringify({
        ...doc,
        schemaVersion: NO_PROGRESS_LANE_SCHEMA_VERSION,
        lane: LANE_ACTIVE,
        noProgressTicks: 0,
        skippedTicks: 0,
        firstNoProgressAt: null,
        promotedFrom,
        promotionHistory: promotionHistoryWith(doc, promotedFrom),
        updatedAt: now,
      }, null, 2)}\n`);
      promoted += 1;
    } catch (err) {
      logger?.warn?.(
        `[watcher] no-progress lane: failed to write promoted ledger during starvation recovery ` +
          `${filePath} (${err?.message || err})`,
      );
      hadWriteErrors = true;
    }
  }

  if (hadReadErrors || hadWriteErrors) {
    const errorLabel = hadReadErrors && hadWriteErrors
      ? 'read/write errors'
      : hadReadErrors ? 'read errors' : 'write errors';
    logger?.warn?.(
      `[watcher] no-progress lane: starvation recovery promoted ${promoted} readable ` +
        `ledger(s) but left campaign marker unwritten after ${errorLabel} (${promotionId})`,
    );
    return {
      attempted: true,
      promoted,
      previouslyPromoted,
      reason: hadReadErrors ? 'ledger-read-failed' : 'ledger-write-failed',
    };
  }

  const totalPromoted = promoted + previouslyPromoted;
  try {
    writeFileAtomicImpl(markerPath, `${JSON.stringify({
      schemaVersion: 1,
      promotionId,
      promoted: totalPromoted,
      promotedThisPass: promoted,
      previouslyPromoted,
      quarantined,
      promotedAt: now,
      reason: 'scheduler-starvation-recovery',
    }, null, 2)}\n`);
  } catch (err) {
    logger?.warn?.(
      `[watcher] no-progress lane: failed to write starvation recovery marker ` +
        `${markerPath} (${err?.message || err})`,
    );
    return { attempted: true, promoted, previouslyPromoted, reason: 'marker-write-failed' };
  }
  if (totalPromoted > 0) {
    logger?.warn?.(
      `[watcher] no-progress lane: promoted ${totalPromoted} slow-lane ledger(s) for ` +
        `scheduler starvation recovery (${promotionId})`,
    );
  }
  return { attempted: true, promoted, previouslyPromoted, reason: 'scheduler-starvation-recovery' };
}

/**
 * Backoff spacing for a demoted PR, in ticks. Starts at the cap, then doubles
 * per no-progress tick and saturates at `maxBackoffTicks`, so the schedule is
 * 1, 2, 4, 8, … capped — never unbounded, never zero.
 */
export function backoffTicksFor(noProgressTicks, {
  cap = DEFAULT_NO_PROGRESS_LANE_CAP,
  maxBackoffTicks = DEFAULT_NO_PROGRESS_MAX_BACKOFF_TICKS,
} = {}) {
  const over = normalizeCount(noProgressTicks) - positiveIntOr(cap, DEFAULT_NO_PROGRESS_LANE_CAP) + 1;
  if (over <= 0) return 0;
  const ceiling = positiveIntOr(maxBackoffTicks, DEFAULT_NO_PROGRESS_MAX_BACKOFF_TICKS);
  // 2**over grows fast; clamp the exponent too so a long-lived ledger can never
  // overflow into Infinity before Math.min sees it.
  const exponent = Math.min(over, 30);
  return Math.min(ceiling, 2 ** (exponent - 1));
}

/**
 * Pure decision: given a ledger doc and the PR's CURRENT head, is this PR due to
 * be walked this tick?
 *
 * A head change always returns due — a new head is new evidence, and holding it
 * back would turn this lane into the very stall it prevents.
 *
 * @returns {{ lane:string, due:boolean, noProgressTicks:number, skippedTicks:number,
 *             backoffTicks:number, headSha:(string|null), reason:string }}
 */
export function evaluateNoProgressLane(ledger, {
  headSha = null,
  decisionFingerprint = null,
  decisionResetCap = DEFAULT_NO_PROGRESS_DECISION_RESET_CAP,
  cap = DEFAULT_NO_PROGRESS_LANE_CAP,
  maxBackoffTicks = DEFAULT_NO_PROGRESS_MAX_BACKOFF_TICKS,
  operatorBlockedRewalkTicks: operatorRewalkTicks = DEFAULT_OPERATOR_BLOCKED_REWALK_TICKS,
  rewalkCeilingTicks = DEFAULT_NO_PROGRESS_REWALK_CEILING_TICKS,
  drainDeferred = false,
} = {}) {
  const ceilingTicks = positiveIntOr(rewalkCeilingTicks, DEFAULT_NO_PROGRESS_REWALK_CEILING_TICKS);
  const head = normalizeHead(headSha);
  const ledgerHead = normalizeHead(ledger?.headSha);
  const base = {
    lane: LANE_ACTIVE,
    due: true,
    noProgressTicks: 0,
    skippedTicks: 0,
    backoffTicks: 0,
    headSha: head,
  };
  if (drainDeferred) return { ...base, reason: 'deferred-by-drain' };
  if (!ledger) return { ...base, reason: 'no-ledger' };
  if (!head || ledgerHead === null || ledgerHead !== head) {
    return { ...base, reason: 'head-changed' };
  }
  if (typeof decisionFingerprint === 'string' && typeof ledger.decisionFingerprint === 'string'
    && decisionFingerprint !== ledger.decisionFingerprint
    && normalizeCount(ledger.decisionResets) < positiveIntOr(decisionResetCap, DEFAULT_NO_PROGRESS_DECISION_RESET_CAP)) {
    return { ...base, reason: 'decision-changed' };
  }
  const noProgressTicks = normalizeCount(ledger.noProgressTicks);
  const selected = ledger.nextAction?.head === head ? ledger.nextAction : null;
  if (selected && selected.actor !== 'remediator'
    ? !isCiWaitNextAction(selected) && !['operator-hold', 'done'].includes(selected.action)
    : ledger.hammerRouteActive === true) {
    return { ...base, noProgressTicks, reason: 'hammer-route-active' };
  }
  if (!selected && !hasOwn(ledger, 'progressClass')) {
    return {
      lane: LANE_OPERATOR_BLOCKED,
      due: true,
      noProgressTicks,
      skippedTicks: 0,
      backoffTicks: 0,
      headSha: head,
      reason: 'legacy-progress-class-missing',
    };
  }
  const progressClass = selected && selected.actor !== 'remediator' ? selected.action === 'operator-hold'
    ? PROGRESS_CLASS_OPERATOR_DECISION_REQUIRED : PROGRESS_CLASS_SELF_RESOLVING
    : normalizeProgressClass(ledger.progressClass);
  if (progressClass === PROGRESS_CLASS_OPERATOR_DECISION_REQUIRED) {
    // LANESTARVE-01: the ceiling applies to every lane. Nothing may keep a PR
    // unwalked for longer than it, whatever the per-lane cadence says.
    const backoffTicks = Math.min(operatorBlockedRewalkTicks(operatorRewalkTicks), ceilingTicks);
    const skippedTicks = normalizeCount(ledger.skippedTicks);
    const due = skippedTicks >= backoffTicks;
    return {
      lane: LANE_OPERATOR_BLOCKED,
      due,
      noProgressTicks,
      skippedTicks,
      backoffTicks,
      rewalkCeilingTicks: ceilingTicks,
      headSha: head,
      reason: due ? 'operator-blocked-due' : 'operator-blocked-flat-wait',
    };
  }
  const uncappedBackoffTicks = backoffTicksFor(noProgressTicks, { cap, maxBackoffTicks });
  if (uncappedBackoffTicks <= 0) {
    return { ...base, noProgressTicks, rewalkCeilingTicks: ceilingTicks, reason: 'under-cap' };
  }
  const backoffTicks = Math.min(uncappedBackoffTicks, ceilingTicks);
  const skippedTicks = normalizeCount(ledger.skippedTicks);
  const due = skippedTicks >= backoffTicks;
  return {
    lane: LANE_SLOW,
    due,
    noProgressTicks,
    skippedTicks,
    backoffTicks,
    rewalkCeilingTicks: ceilingTicks,
    headSha: head,
    reason: due
      ? (uncappedBackoffTicks > ceilingTicks ? 'slow-lane-rewalk-ceiling' : 'slow-lane-due')
      : 'slow-lane-backoff',
  };
}

/**
 * Record that a demoted PR was skipped this tick. Bumps only the skip counter, so
 * the PR walks closer to being due rather than further from it.
 */
export function recordNoProgressLaneSkip(rootDir, identity, {
  headSha,
  watcherGeneration = null,
  now = null,
  logger = console,
} = {}) {
  const head = normalizeHead(headSha);
  const existing = readNoProgressLane(rootDir, identity, { logger });
  if (!existing || normalizeHead(existing.headSha) !== head) {
    // Skipping is only ever decided from a matching-head ledger; a mismatch here
    // means the head moved between evaluate and record. Do nothing rather than
    // fabricate a series against the new head.
    return { skippedTicks: 0, headSha: head };
  }
  const refreshed = resetLaneForGeneration(existing, watcherGeneration, now);
  if (refreshed !== existing) {
    writeLedger(rootDir, identity, refreshed);
    return { skippedTicks: 0, headSha: head };
  }
  const skippedTicks = normalizeCount(existing.skippedTicks) + 1;
  writeLedger(rootDir, identity, {
    ...existing,
    schemaVersion: NO_PROGRESS_LANE_SCHEMA_VERSION,
    ...(watcherGeneration ? { watcherGeneration } : {}),
    skippedTicks,
    // Preserve explicit null (no walk) and migrate only absent legacy anchors.
    lastRunAt: existing.lastRunAt !== undefined ? existing.lastRunAt : (existing.updatedAt ?? null),
    updatedAt: now || existing.updatedAt || null,
  });
  return { skippedTicks, headSha: head };
}

/**
 * Record the outcome of actually walking this PR. `fingerprint` is the
 * post-walk `subjectProgressFingerprint`; comparing it with the previous tick's
 * is what decides progress.
 *
 * @returns {{ lane:string, progressed:boolean, noProgressTicks:number,
 *             backoffTicks:number, demoted:boolean, headSha:(string|null),
 *             firstNoProgressAt:(string|null) }}
 */
export function recordNoProgressLaneRun(rootDir, identity, {
  headSha,
  fingerprint,
  decisionFingerprint = null,
  watcherGeneration = null,
  progressClass = PROGRESS_CLASS_SELF_RESOLVING,
  operatorHold = false,
  hammerRouteActive = false,
  nextAction = null,
  operatorReason = null,
  urgent = false,
  escalate = true,
  cap = DEFAULT_NO_PROGRESS_LANE_CAP,
  maxBackoffTicks = DEFAULT_NO_PROGRESS_MAX_BACKOFF_TICKS,
  decisionResetCap = DEFAULT_NO_PROGRESS_DECISION_RESET_CAP,
  operatorBlockedRewalkTicks: operatorRewalkTicks = DEFAULT_OPERATOR_BLOCKED_REWALK_TICKS,
  now = null,
  logger = console,
} = {}) {
  const head = normalizeHead(headSha);
  // No head to key on → no series is possible, so record nothing rather than
  // writing a ledger that can never match a later tick. `evaluateNoProgressLane`
  // already returns `due` for a headless subject, so this fails open by
  // construction: an unknown head is walked at full speed, every tick.
  if (head === null) return null;
  const selected = nextAction?.head === head ? nextAction : null;
  if (selected) {
    operatorHold = selected.action === 'operator-hold';
    // A remediator action needs observed job activity; selecting it alone does
    // not prove an actor exists. Other actions retain their recovery workflow.
    if (selected.actor !== 'remediator') {
      progressClass = selected.action === 'operator-hold'
        ? PROGRESS_CLASS_OPERATOR_DECISION_REQUIRED : PROGRESS_CLASS_SELF_RESOLVING;
      hammerRouteActive = !isCiWaitNextAction(selected) && !['operator-hold', 'done'].includes(selected.action);
    }
    if (selected.queue?.deferredBy === 'drain') escalate = false;
  }
  const ledger = readNoProgressLane(rootDir, identity, { logger });
  const sameHead = normalizeHead(ledger?.headSha) === head;
  const existing = sameHead ? resetLaneForGeneration(ledger, watcherGeneration, now) : ledger;
  if (sameHead && !operatorHold && selected?.queue?.deferredBy === 'drain'
    && (selected.actor !== 'remediator' || hammerRouteActive)) {
    // Drain is a scheduling observation, never progress or a charged attempt.
    // Keep the pre-drain fingerprint, counters and first-progress clock intact.
    writeLedger(rootDir, identity, { ...existing, nextAction: selected,
      progressClass: PROGRESS_CLASS_SELF_RESOLVING, hammerRouteActive: true, lane: LANE_ACTIVE,
      ...(watcherGeneration ? { watcherGeneration } : {}),
      lastRunAt: now, updatedAt: now });
    return { lane: LANE_ACTIVE, progressClass: PROGRESS_CLASS_SELF_RESOLVING,
      progressed: false, noProgressTicks: normalizeCount(existing.noProgressTicks),
      firstNoProgressAt: existing.firstNoProgressAt, backoffTicks: 0, demoted: false, headSha: head,
      escalated: false, decisionReset: false };
  }
  const sameFingerprint = sameHead
    && typeof existing?.fingerprint === 'string'
    && existing.fingerprint === fingerprint;
  const priorNoProgress = sameHead ? normalizeCount(existing?.noProgressTicks) : 0;

  // LANESTARVE-01 — the two loop-breakers. Both only ever move the series TOWARD
  // being walked; neither can make a PR wait longer than it does today.
  //
  // (1) Decision change. `sameFingerprint` says the review row did not move, but
  //     the row is blind to CI, mergeability, and lease ownership. If the
  //     handler's own reason set changed, the PR's blocker changed, so the
  //     no-progress series is stale evidence and restarts. Bounded by
  //     `decisionResetCap` per head so a flapping reason set cannot hold a
  //     genuinely-wedged PR in the active lane forever.
  //
  // (2) Non-escalating walk. A walk the lane did not schedule — the scheduler's
  //     starvation floor admitting a deferred handler into an otherwise idle
  //     tick — must not double the backoff. Charging a PR for a look it never
  //     asked for is precisely how deferral became self-reinforcing: every
  //     attempt to escape the lane made the next escape twice as far away.
  const priorDecisionResets = sameHead ? normalizeCount(existing?.decisionResets) : 0;
  const resetCap = positiveIntOr(decisionResetCap, DEFAULT_NO_PROGRESS_DECISION_RESET_CAP);
  const decisionChanged = sameFingerprint
    && typeof decisionFingerprint === 'string'
    && typeof existing?.decisionFingerprint === 'string'
    && existing.decisionFingerprint !== decisionFingerprint;
  const decisionResetHonoured = decisionChanged && priorDecisionResets < resetCap;
  const decisionResets = sameHead
    ? (decisionResetHonoured ? priorDecisionResets + 1 : priorDecisionResets)
    : 0;
  const escalating = escalate !== false;
  let noProgressTicks;
  if (urgent || !sameFingerprint || decisionResetHonoured) {
    noProgressTicks = 0;
  } else if (escalating) {
    noProgressTicks = priorNoProgress + 1;
  } else {
    noProgressTicks = priorNoProgress;
  }
  if (decisionChanged && !decisionResetHonoured) {
    logger?.warn?.(
      `[watcher] no-progress lane: ${identity?.repo ?? 'unknown'}#${Number(identity?.prNumber)} ` +
        `handler decision changed again on head ${head.slice(0, 12)} but the decision-reset cap ` +
        `(${resetCap}) is spent; holding the slow-lane series at ` +
        `no_progress_ticks=${priorNoProgress + (escalating ? 1 : 0)}`,
    );
  }
  const normalizedProgressClass = normalizeProgressClass(progressClass);
  const backoffTicks = hammerRouteActive ? 0 : normalizedProgressClass === PROGRESS_CLASS_OPERATOR_DECISION_REQUIRED
    ? operatorBlockedRewalkTicks(operatorRewalkTicks)
    : backoffTicksFor(noProgressTicks, { cap, maxBackoffTicks });
  const lane = hammerRouteActive ? LANE_ACTIVE : normalizedProgressClass === PROGRESS_CLASS_OPERATOR_DECISION_REQUIRED
    ? LANE_OPERATOR_BLOCKED
    : (backoffTicks > 0 ? LANE_SLOW : LANE_ACTIVE);
  const priorLane = sameHead ? (existing?.lane || LANE_ACTIVE) : LANE_ACTIVE;
  // A decision-only reset restarts the series, so the "stuck since" stamp and
  // the already-emitted stalled event both belong to a stall that no longer
  // describes this PR. Drop them with the counter, exactly as a row change does.
  const seriesContinues = sameFingerprint && !decisionResetHonoured;
  const firstNoProgressAt = (seriesContinues ? existing?.firstNoProgressAt : null)
    || (noProgressTicks > 0 ? now : null)
    || null;
  const priorStalledEvent = seriesContinues && existing?.stalledEvent
    ? existing.stalledEvent
    : null;
  // The operator-decision alert debounce is a SEPARATE durable store, keyed by
  // repo/PR/head/review-state fingerprint --- and NOT by decisionFingerprint. A
  // decision-only reset keeps the review-state fingerprint identical, so a
  // debounce file written for an earlier blocker on this head still matches and
  // would suppress the alert for the new series.
  //
  // That is precisely the case this reset exists to represent: "the blocker
  // moved even though the row did not." Restarting the counter while silently
  // holding the old debounce would park a PR on a DIFFERENT operator-required
  // condition and never tell the operator. `clearNoProgressLane` already clears
  // this store when the whole lane is dropped; a decision-only reset has the
  // same claim on it.
  if (decisionResetHonoured) {
    clearOperatorDecisionAlertState(rootDir, identity, { logger });
  }
  const priorPromotedFrom = sameHead && existing?.promotedFrom && typeof existing.promotedFrom === 'object'
    ? existing.promotedFrom
    : null;
  const priorPromotionHistory = sameHead && Array.isArray(existing?.promotionHistory)
    ? existing.promotionHistory.filter((entry) => entry && typeof entry === 'object')
    : [];
  writeLedger(rootDir, identity, {
    schemaVersion: NO_PROGRESS_LANE_SCHEMA_VERSION,
    ...(existing?.generationHistory ? { generationHistory: existing.generationHistory } : {}),
    ...(existing?.generationResets ? { generationResets: existing.generationResets } : {}),
    ...(watcherGeneration || existing?.watcherGeneration
      ? { watcherGeneration: watcherGeneration || existing.watcherGeneration } : {}),
    repo: identity?.repo ?? null,
    prNumber: Number(identity?.prNumber),
    headSha: head,
    fingerprint: typeof fingerprint === 'string' ? fingerprint : null,
    // Carried forward when this walk reported nothing usable, so an occasional
    // silent handler does not erase the decision baseline the next one needs.
    decisionFingerprint: typeof decisionFingerprint === 'string'
      ? decisionFingerprint
      : (sameHead && typeof existing?.decisionFingerprint === 'string'
        ? existing.decisionFingerprint
        : null),
    decisionResets,
    progressClass: normalizedProgressClass,
    hammerRouteActive: hammerRouteActive === true,
    ...(selected ? { nextAction: selected } : {}),
    noProgressTicks,
    // A walked PR starts its next backoff window from zero regardless of outcome.
    skippedTicks: 0,
    lane,
    // COMMENTCLOSE-01: WHY an operator is needed, when the handler named it.
    ...(lane === LANE_OPERATOR_BLOCKED && typeof operatorReason === 'string' && operatorReason
      ? { operatorReason }
      : {}),
    firstNoProgressAt,
    ...(priorStalledEvent ? { stalledEvent: priorStalledEvent } : {}),
    ...(priorPromotedFrom ? { promotedFrom: priorPromotedFrom } : {}),
    ...(priorPromotionHistory.length > 0 ? { promotionHistory: priorPromotionHistory } : {}),
    ...(sameHead && typeof existing?.ciWaitAdmittedSignal === 'string'
      ? { ciWaitAdmittedSignal: existing.ciWaitAdmittedSignal } : {}),
    lastRunAt: now || null,
    updatedAt: now || null,
  });
  return {
    lane,
    progressClass: normalizedProgressClass,
    progressed: !sameFingerprint,
    // A decision-only reset is NOT review-state progress — `progressed` stays
    // false so the stalled-event/alert paths are unchanged — but it does clear
    // the no-progress series, so report it separately for the operator.
    decisionChanged,
    decisionReset: decisionResetHonoured,
    decisionResets,
    escalated: escalating,
    noProgressTicks,
    firstNoProgressAt,
    backoffTicks,
    demoted: lane === LANE_SLOW && priorLane !== LANE_SLOW,
    headSha: head,
  };
}

export function maybeMarkNoProgressStalledEvent(rootDir, identity, {
  headSha,
  fingerprint,
  noProgressTicks,
  firstNoProgressAt = null,
  missingInput = 'review-state-unchanged',
  producer = null,
  thresholdTicks = DEFAULT_NO_PROGRESS_STALLED_EVENT_TICKS,
  now = null,
  logger = console,
} = {}) {
  const threshold = positiveIntOr(thresholdTicks, DEFAULT_NO_PROGRESS_STALLED_EVENT_TICKS);
  if (normalizeCount(noProgressTicks) < threshold) return null;
  const head = normalizeHead(headSha);
  const existing = readNoProgressLane(rootDir, identity, { logger });
  if (!existing || normalizeHead(existing.headSha) !== head) return null;
  if (typeof existing.fingerprint === 'string' && existing.fingerprint !== fingerprint) return null;
  if (existing?.stalledEvent?.emitted === true) return null;

  const event = buildNoProgressStalledEvent({
    identity,
    headSha: head,
    noProgressTicks,
    firstNoProgressAt,
    missingInput,
    producer,
    observedAt: now,
  });
  writeLedger(rootDir, identity, {
    ...existing,
    schemaVersion: NO_PROGRESS_LANE_SCHEMA_VERSION,
    stalledEvent: {
      emitted: false,
      pendingSince: existing?.stalledEvent?.pendingSince || now || null,
      emittedAt: null,
      missingInput: event.missingInput,
      producer: event.producer,
      noProgressTicks: event.noProgressTicks,
    },
    updatedAt: now || existing.updatedAt || null,
  });
  return event;
}

export function markNoProgressStalledEventEmitted(rootDir, identity, event, {
  emittedAt = null,
  fingerprint = null,
  logger = console,
} = {}) {
  const existing = readNoProgressLane(rootDir, identity, { logger });
  if (!existing || normalizeHead(existing.headSha) !== normalizeHead(event?.headSha)) return false;
  if (fingerprint !== null && existing.fingerprint !== fingerprint) return false;
  const existingEvent = existing.stalledEvent;
  if (!existingEvent || existingEvent.emitted === true) return existingEvent?.emitted === true;
  if (existingEvent.missingInput !== event?.missingInput) return false;
  writeLedger(rootDir, identity, {
    ...existing,
    schemaVersion: NO_PROGRESS_LANE_SCHEMA_VERSION,
    stalledEvent: {
      ...existingEvent,
      emitted: true,
      emittedAt: emittedAt || null,
    },
    updatedAt: emittedAt || existing.updatedAt || null,
  });
  return true;
}

export function operatorDecisionAlertStateDir(rootDir) {
  return join(rootDir, 'data', 'watcher-no-progress-lane', 'operator-decision-alerts');
}

function operatorDecisionAlertFilePrefix(identity) {
  const safeRepo = sanitizePathSegment(String(identity?.repo ?? '').replace(/\//g, '__'));
  return `${safeRepo}-pr-${Number(identity?.prNumber)}-`;
}

function fingerprintKey(value) {
  const normalized = typeof value === 'string' && value.length > 0 ? value : 'no-fingerprint';
  return createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

function operatorDecisionAlertStatePath(rootDir, identity, headSha, fingerprint) {
  const safeHead = sanitizePathSegment(headSha || 'no-sha');
  return join(
    operatorDecisionAlertStateDir(rootDir),
    `${operatorDecisionAlertFilePrefix(identity)}${safeHead}-${fingerprintKey(fingerprint)}.json`,
  );
}

export function clearOperatorDecisionAlertState(rootDir, identity, { logger = console } = {}) {
  const dir = operatorDecisionAlertStateDir(rootDir);
  const prefix = operatorDecisionAlertFilePrefix(identity);
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (err?.code === 'ENOENT') return true;
    logger?.warn?.(
      `[watcher] no-progress lane: failed to list operator-decision alert debounce dir ${dir} ` +
        `(${err?.code || err?.message || 'unknown'})`,
    );
    return false;
  }
  let ok = true;
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.startsWith(prefix) || !entry.name.endsWith('.json')) continue;
    const filePath = join(dir, entry.name);
    try {
      rmSync(filePath, { force: true });
    } catch (err) {
      ok = false;
      logger?.warn?.(
        `[watcher] no-progress lane: failed to remove operator-decision alert debounce ${filePath} ` +
          `(${err?.code || err?.message || 'unknown'})`,
      );
    }
  }
  return ok;
}

// COMMENTCLOSE-01: operator-blocked reasons that are not "findings unresolved".
// A draft looked identical to a stranded remediation, so nobody knew to mark it
// ready (agent-os#7311).
const OPERATOR_BLOCKED_REASON_TEXT = Object.freeze({
  'withheld-head-review-failed': 'The automatic exact-head recovery review has a terminal failure after normal retry policy. Inspect the preserved failure evidence and retrigger review or push a new head.',
  'review-retry-cap-exhausted': 'Reviewer retries on this head are exhausted. Inspect the preserved failure evidence and retrigger the review or push a new head.',
  'pr-is-draft': 'The PR is a draft; the pipeline never marks a PR ready for review, so the hammer will not take it. ' +
    'Mark it ready for review (gh pr ready) or close it.',
});

export async function maybeFireOperatorDecisionRequiredAlert({
  rootDir,
  identity,
  headSha,
  operatorReason = null,
  fingerprint = null,
  noProgressTicks,
  firstNoProgressAt = null,
  thresholdTicks = DEFAULT_OPERATOR_BLOCKED_ALERT_NO_PROGRESS_TICKS,
  deliverAlertFn,
  logger = console,
  now = Date.now(),
  fsImpl = { existsSync, mkdirSync, readFileSync, writeFileSync },
} = {}) {
  if (typeof deliverAlertFn !== 'function') return false;
  const threshold = positiveIntOr(thresholdTicks, DEFAULT_OPERATOR_BLOCKED_ALERT_NO_PROGRESS_TICKS);
  if (normalizeCount(noProgressTicks) < threshold) return false;

  const statePath = operatorDecisionAlertStatePath(rootDir, identity, normalizeHead(headSha), fingerprint);
  try {
    if (fsImpl.existsSync(statePath)) return false;
  } catch {
    // Read faults fail toward one alert; the write below still debounces future ticks.
  }

  const repo = identity?.repo ?? 'unknown-repo';
  const prNumber = Number(identity?.prNumber);
  const namedReasonText = OPERATOR_BLOCKED_REASON_TEXT[operatorReason] || null;
  const observations =
    `No-progress observations=${normalizeCount(noProgressTicks)} on head ${(normalizeHead(headSha) || 'unknown').slice(0, 12)}.`;
  const text = namedReasonText
    ? `Adversarial-watcher: ${repo}#${prNumber} is parked awaiting operator decision. ${observations} ${namedReasonText}`
    : (
      `Adversarial-watcher: ${repo}#${prNumber} is parked awaiting operator decision. ` +
      `Remediation stopped or failed with findings unresolved; AMA is not eligible while blocking findings remain. ` +
      `${observations} ` +
      `Review the PR thread and either remediate, approve the risk, or close the PR.`
    );
  await deliverAlertFn(text, {
    event: 'adversarial_review.operator_decision_required',
    payload: {
      repo,
      prNumber,
      headSha: normalizeHead(headSha),
      fingerprint: typeof fingerprint === 'string' ? fingerprint : null,
      fingerprintKey: fingerprintKey(fingerprint),
      noProgressTicks: normalizeCount(noProgressTicks),
      firstNoProgressAt,
      thresholdTicks: threshold,
      reason: namedReasonText ? operatorReason : 'remediation-terminal-findings-unresolved',
    },
  });

  try {
    fsImpl.mkdirSync(operatorDecisionAlertStateDir(rootDir), { recursive: true });
    fsImpl.writeFileSync(statePath, `${JSON.stringify({
      repo,
      prNumber,
      headSha: normalizeHead(headSha),
      fingerprint: typeof fingerprint === 'string' ? fingerprint : null,
      fingerprintKey: fingerprintKey(fingerprint),
      alertedAt: new Date(now).toISOString(),
      noProgressTicks: normalizeCount(noProgressTicks),
      thresholdTicks: threshold,
    }, null, 2)}\n`);
  } catch (err) {
    logger?.warn?.(
      `[watcher] no-progress lane: failed to persist operator-decision alert debounce ` +
        `state (${err?.message || err})`,
    );
  }
  return true;
}
