// INCONCLUSIVERETRY-01b: a closer result that cannot conclude is an owned
// retry with backoff. It spends no closer budget. Repeated head-independent
// stops park the PR until recovery.
//
// One classifier and one owned-retry record, shared by the ended-launch
// observation in dispatch-closer and the closure-budget escalation.
//
// - Stop reasons reuse the HAMSELFERRORS-01 origin registry: `closer` and
//   `infrastructure` origins are inconclusive, `world` origins are real. The
//   terminal audit records an unregistered code as the registered
//   `unregistered-stop-code` infrastructure deferral (MRQ-02).
// - Launch failures the registry cannot see (the worker never started, or a
//   checkout, provision or helper bootstrap failed) are inconclusive.
// - Anything else is real and keeps its existing terminal, counted handling.
//
// The record grants nothing. Every retry is an ordinary closer dispatch, so
// exact-head review, attestation, leases and required checks all run again.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { writeFileAtomic } from '../atomic-write.mjs';
import { REVIEW_SERVICE_REVISION } from '../review-service-revision.mjs';
import { LIVE_HEAD_CREDENTIAL_STOPS, LIVE_PACK_OPERATOR_EDIT, registeredHammerStopOrigin, UNREGISTERED_STOP_CODE } from './hammer-stop-origin.mjs';
import { isHarnessFault, SOCKET_PATH_HARNESS_FAULT } from '../harness-fault.mjs';

export const CLOSER_INCONCLUSIVE_RETRY_OWNER = 'watcher';
export const CLOSER_INCONCLUSIVE_WAIT_CLASS = 'closer-inconclusive';
export const CLOSER_INCONCLUSIVE_BACKOFF_REASON = 'closer-inconclusive-retry-backoff';
export const CLOSER_INCONCLUSIVE_RETRY_DEFAULTS = Object.freeze({
  surfaceAfterAttempts: 3,
  backoffBaseMs: 5 * 60_000,
  backoffMaxMs: 60 * 60_000,
});

// Launch-level failures: no closer helper ran, so no stop reason exists.
// Underscore and hyphen spellings are equivalent.
export const CLOSER_INCONCLUSIVE_LAUNCH_FAILURES = Object.freeze(new Set([
  'spawn-never-registered',
  'worker-never-started',
  'scratch-missing',
  'dispatch-phase-scripts-missing',
  'checkout-failed',
  'provision-failed',
  'endpoint-bootstrap-failed',
  'helper-bootstrap-failed',
]));

// Observation failures outside the stop registry.
const INCONCLUSIVE_OBSERVATIONS = new Set([
  ...CLOSER_INCONCLUSIVE_LAUNCH_FAILURES,
  'github-unreachable',
  'pr-mergeability-unknown',
  'mergeability-unknown',
  'live-pr-probe-failed',
  'live-pr-state-unknown',
  'hammer-outcome-unconfirmed',
]);

const MAX_HEADS = 8;
const MAX_LAUNCHES = 32;

function code(value) {
  const text = String(value ?? '').trim().toLowerCase().replace(/_/g, '-');
  return text === SOCKET_PATH_HARNESS_FAULT ? text : text.split(':')[0];
}

export function isPrScopedCloserStop(reason) {
  return reason === UNREGISTERED_STOP_CODE || LIVE_HEAD_CREDENTIAL_STOPS.has(reason);
}

export function auditedCloserHeadPark(audit, headSha) {
  if (!headSha || audit?.headSha !== headSha || audit.status === 'succeeded') return null;
  return audit.attempts?.some(attempt => attempt.outcome === 'failed-without-merge'
    && code(attempt.reason) === LIVE_PACK_OPERATOR_EDIT) ? LIVE_PACK_OPERATOR_EDIT : null;
}

/**
 * @returns {{ kind: 'inconclusive'|'real', reason: string, origin: string }}
 */
export function classifyCloserOutcome({ reason = null, failureClass = null } = {}) {
  const raw = String(reason ?? '').trim();
  const launch = code(failureClass);
  // A generic harness diagnostic cannot make a registered counted stop refundable.
  const launchHarnessFault = isHarnessFault(launch)
    && (CLOSER_INCONCLUSIVE_LAUNCH_FAILURES.has(launch) || registeredHammerStopOrigin(launch) !== 'world');
  // A wall-clock stop can be the outer supervisor expiring while provision
  // waits. Require positive launch evidence; a bare expiry stays counted.
  if (code(raw) === 'hammer-wall-clock-exceeded'
    && launchHarnessFault) {
    return { kind: 'inconclusive', reason: code(raw), origin: 'infrastructure' };
  }
  if (raw) {
    const origin = registeredHammerStopOrigin(raw);
    if (origin) {
      return { kind: origin === 'world' ? 'real' : 'inconclusive',
        reason: /^history-read-failed:(?:transient|permanent):[a-z0-9-]+$/.test(raw) ? raw : code(raw), origin };
    }
    if (isHarnessFault(raw)) {
      return { kind: 'inconclusive', reason: code(raw), origin: 'infrastructure' };
    }
    if (INCONCLUSIVE_OBSERVATIONS.has(code(raw))) {
      return { kind: 'inconclusive', reason: code(raw), origin: 'infrastructure' };
    }
    // An unregistered code seen only at launch end (not through the terminal
    // audit) keeps the bounded, counted exit refund below: no extra credit.
  }
  if (launchHarnessFault) {
    return { kind: 'inconclusive', reason: launch, origin: 'infrastructure' };
  }
  if (CLOSER_INCONCLUSIVE_LAUNCH_FAILURES.has(launch)) return { kind: 'inconclusive', reason: launch, origin: 'launch' };
  return { kind: 'real', reason: code(raw) || launch || 'unclassified', origin: 'unknown' };
}

function positiveInt(value, fallback, min) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= min ? number : fallback;
}

export function closerInconclusiveRetryPolicy(cfg = null) {
  const source = cfg?.closerInconclusiveRetry || {};
  const defaults = CLOSER_INCONCLUSIVE_RETRY_DEFAULTS;
  const backoffBaseMs = positiveInt(source.backoffBaseMs, defaults.backoffBaseMs, 1000);
  return {
    surfaceAfterAttempts: positiveInt(source.surfaceAfterAttempts, defaults.surfaceAfterAttempts, 1),
    backoffBaseMs,
    backoffMaxMs: Math.max(backoffBaseMs, positiveInt(source.backoffMaxMs, defaults.backoffMaxMs, 1000)),
  };
}

// The first N-1 retries keep the next-pass cadence the HAMSELFERRORS-01
// in-run correction already uses. From attempt N on, the delay doubles.
export function closerInconclusiveRetryDelayMs(attempt, policy = CLOSER_INCONCLUSIVE_RETRY_DEFAULTS, reason) {
  // These stops have no known short-lived recovery condition.
  const firstPacedAttempt = isPrScopedCloserStop(reason) ? 1 : policy.surfaceAfterAttempts;
  if (attempt < firstPacedAttempt) return 0;
  return Math.min(policy.backoffMaxMs, policy.backoffBaseMs * 2 ** (attempt - firstPacedAttempt));
}

function safeSegment(value) {
  return String(value ?? '').replace(/[^A-Za-z0-9._-]/g, '-');
}

export function closerInconclusiveRetryFilePath(rootDir, { repo, prNumber } = {}) {
  return join(rootDir, 'data', 'follow-up-jobs', 'closer-inconclusive-retries',
    `${safeSegment(String(repo ?? '').replace(/\//g, '__'))}-pr-${Number(prNumber)}.json`);
}

function emptyRecord(identity) {
  return { schemaVersion: 1, repo: identity?.repo, prNumber: Number(identity?.prNumber),
    owner: CLOSER_INCONCLUSIVE_RETRY_OWNER, heads: {} };
}

export function readCloserInconclusiveRetries(rootDir, identity) {
  let raw;
  try { raw = readFileSync(closerInconclusiveRetryFilePath(rootDir, identity), 'utf8'); }
  catch (error) {
    if (error?.code === 'ENOENT') return emptyRecord(identity);
    return { ...emptyRecord(identity), __corrupt: true };
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
      || !parsed.heads || typeof parsed.heads !== 'object' || Array.isArray(parsed.heads)
      || Object.values(parsed.heads).some(entry => !entry || typeof entry !== 'object'
        || (entry.launches !== undefined && !Array.isArray(entry.launches)))) throw new Error('shape');
    const stop = parsed.prStop;
    if (stop !== undefined && (!isPrScopedCloserStop(stop?.reason) || !stop.stopCode
      || !stop.headSha || !stop.launchRequestId || !Number.isSafeInteger(stop.attempt) || stop.attempt < 1
      || !Number.isSafeInteger(stop.surfaceAfterAttempts) || stop.surfaceAfterAttempts < 1
      || !Number.isFinite(Date.parse(stop.lastAttemptAt)) || !Number.isFinite(Date.parse(stop.nextAttemptAt)))) {
      throw new Error('PR stop shape');
    }
    return parsed;
  } catch { return { ...emptyRecord(identity), __corrupt: true }; }
}

function writeRecord(rootDir, identity, doc) {
  const file = closerInconclusiveRetryFilePath(rootDir, identity);
  mkdirSync(join(file, '..'), { recursive: true });
  const heads = Object.entries(doc.heads)
    .sort(([, a], [, b]) => (Date.parse(b?.lastAttemptAt) || 0) - (Date.parse(a?.lastAttemptAt) || 0))
    .slice(0, MAX_HEADS);
  writeFileAtomic(file, `${JSON.stringify({ ...doc, heads: Object.fromEntries(heads) }, null, 2)}\n`);
}

export function hasRecordedCloserRetryLaunch(doc, { headSha, launchRequestId, reason }) {
  const heads = isPrScopedCloserStop(reason) ? Object.values(doc.heads) : [doc.heads[headSha]];
  return doc.prStop?.launchRequestId === launchRequestId
    || heads.some(head => head?.launches?.some(launch => launch?.launchRequestId === launchRequestId));
}

/**
 * Record one inconclusive ended launch. Idempotent per launch: the closer
 * re-observes an ended launch on every pass until it is replaced.
 * Preserve a corrupt record for recovery. It may contain a source hold.
 */
export function recordCloserInconclusiveRetry(rootDir, identity, {
  headSha, launchRequestId, reason, now = new Date().toISOString(), policy = CLOSER_INCONCLUSIVE_RETRY_DEFAULTS,
  reviewServiceRevision = REVIEW_SERVICE_REVISION, sourcePublished = false, originalReason = null,
} = {}) {
  if (!headSha || !launchRequestId) return { recorded: false, reason: 'identity-missing', entry: null };
  const current = readCloserInconclusiveRetries(rootDir, identity);
  if (current.__corrupt) return { recorded: false, reason: 'retry-record-unreadable', entry: null };
  const doc = current;
  const prior = doc.heads[headSha];
  const launches = Array.isArray(prior?.launches) ? prior.launches : [];
  const prScoped = isPrScopedCloserStop(reason);
  if (hasRecordedCloserRetryLaunch(doc, { headSha, launchRequestId, reason })) {
    return { recorded: false, reason: 'already-recorded', entry: prior };
  }
  const attempt = Number(prior?.attempt || 0) + 1;
  const nextAttemptAt = new Date(Date.parse(now) + closerInconclusiveRetryDelayMs(attempt, policy, reason)).toISOString();
  const entry = {
    owner: CLOSER_INCONCLUSIVE_RETRY_OWNER, attempt, reason, lastAttemptAt: now, nextAttemptAt,
    // An ordinary retry is due at this time.
    deadline: nextAttemptAt,
    surfaceAfterAttempts: policy.surfaceAfterAttempts,
    surfacedAt: prior?.surfacedAt || null,
    reviewServiceRevision: reviewServiceRevision || null,
    launches: [...launches, { launchRequestId, reason, at: now, ...(sourcePublished && { sourcePublished }) }].slice(-MAX_LAUNCHES),
  };
  const stopCode = reason === UNREGISTERED_STOP_CODE ? code(originalReason) : code(reason);
  if (prScoped && stopCode) entry.prScoped = true;
  const latest = !doc.prStop || Date.parse(now) >= Date.parse(doc.prStop.lastAttemptAt);
  if (entry.prScoped && latest) {
    const previous = doc.prStop;
    const sameStop = previous?.reason === reason && previous.stopCode === stopCode
      && !retryRevisionChanged(previous, reviewServiceRevision);
    const stopAttempt = sameStop ? previous.attempt + 1 : 1;
    const retryAt = new Date(Date.parse(now) + closerInconclusiveRetryDelayMs(stopAttempt, policy, reason)).toISOString();
    doc.prStop = { owner: entry.owner, reason, stopCode, headSha, launchRequestId,
      attempt: stopAttempt, lastAttemptAt: now, nextAttemptAt: retryAt, deadline: retryAt,
      surfaceAfterAttempts: policy.surfaceAfterAttempts, surfacedAt: sameStop ? previous.surfacedAt : null,
      reviewServiceRevision: entry.reviewServiceRevision };
  } else if (latest && !prScoped) {
    delete doc.prStop;
  }
  writeRecord(rootDir, identity, { ...doc, heads: { ...doc.heads, [headSha]: entry } });
  return { recorded: true, entry, prStop: entry.prScoped && latest ? doc.prStop : null };
}

export function markCloserInconclusiveRetrySurfaced(rootDir, identity, { headSha, now, prStopLaunchId }) {
  const doc = readCloserInconclusiveRetries(rootDir, identity);
  const entry = prStopLaunchId ? doc.prStop : doc.heads?.[headSha];
  if (prStopLaunchId && entry?.launchRequestId !== prStopLaunchId) return null;
  if (doc.__corrupt || !entry || entry.surfacedAt) return entry || null;
  const surfaced = { ...entry, surfacedAt: now };
  writeRecord(rootDir, identity, prStopLaunchId ? { ...doc, prStop: surfaced }
    : { ...doc, heads: { ...doc.heads, [headSha]: surfaced } });
  return surfaced;
}

function retryRevisionChanged(entry, revision) {
  // An unknown revision proves no deployment change.
  return Boolean(entry?.reviewServiceRevision && revision && entry.reviewServiceRevision !== revision);
}

/**
 * Pure: must the next closer dispatch for this head wait for its backoff?
 * CLOSERRETRYREFUND-01: a new review-service revision is how a closer fault is
 * fixed, so it releases the backoff once. The next inconclusive launch is
 * recorded under the new revision and paces normally again.
 */
export function evaluateCloserInconclusiveRetryGate(doc, { headSha, now, reviewServiceRevision = REVIEW_SERVICE_REVISION }) {
  const head = doc?.heads?.[headSha];
  const prStop = retryRevisionChanged(doc?.prStop, reviewServiceRevision) ? null : doc?.prStop;
  const entry = prStop || (head?.prScoped ? null : head) || null;
  const parked = Boolean(prStop && prStop.attempt >= prStop.surfaceAfterAttempts);
  const nowMs = typeof now === 'number' ? now : Date.parse(now);
  const retryAfterMs = entry ? Date.parse(entry.nextAttemptAt) - nowMs : NaN;
  const revisionChanged = retryRevisionChanged(entry, reviewServiceRevision);
  return { wait: !revisionChanged && Number.isFinite(retryAfterMs) && retryAfterMs > 0,
    retryAfterMs: revisionChanged ? 0 : Math.max(0, retryAfterMs || 0), entry,
    ...(parked ? { parked: true } : {}),
    ...(revisionChanged ? { revisionChanged: true } : {}) };
}

/** Every launch this PR's owner classified as inconclusive, across heads. */
export function closerInconclusiveLaunchIds(doc) {
  return new Set(Object.values(doc?.heads || {}).flatMap(entry =>
    (Array.isArray(entry?.launches) ? entry.launches : []).map(launch => launch?.launchRequestId).filter(Boolean)));
}

export function closerInconclusiveNotice({ entry, owner = CLOSER_INCONCLUSIVE_RETRY_OWNER }) {
  return `closer could not conclude ${entry.attempt} times (last: ${entry.reason}); `
    + `owner ${owner} retries at ${entry.nextAttemptAt}; no closer budget was spent; `
    + 'recommended next action: repair the named infrastructure fault, the owned retry then proceeds through every merge check';
}
