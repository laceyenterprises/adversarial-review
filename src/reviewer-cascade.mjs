import { normalizeReviewerModel } from './adapters/subject/github-pr/routing.mjs';
/**
 * Per-PR transient-failure ("cascade") backoff state for reviewer spawns.
 *
 * "Cascade" is the LiteLLM/upstream-provider failure class ("all upstream
 * attempts failed"); the module now tracks EVERY transient reviewer failure
 * class (oauth-broken, reviewer-timeout, launchctl-bootstrap, quota-exhausted,
 * broker-unavailable, github-unavailable, deploy-wedge, provider-overloaded,
 * reviewer-empty-output, token-refresh-pending, attestation-sign-failed,
 * hcp-unavailable, infra-runtime-missing-library) under the original name. The contract that makes this state matter:
 * transient failures must NOT burn `reviewed_prs.review_attempts` — the row
 * settles to `pending-upstream` and this file-backed gate
 * (`shouldBackoffReviewerSpawn`, consulted by pollOnce before the claim CAS)
 * decides when the watcher may re-attempt.
 *
 * Why files under data/cascade-state/ and not SQLite or memory: the state
 * must survive watcher restarts (a crash-looping watcher must not hammer a
 * struggling provider from a fresh counter), and the atomic
 * tmp+fsync+rename write below keeps a crashed writer from ever leaving a
 * torn JSON that would (fail-closed) park the PR.
 */
import { reviewerTimeoutBudget, REVIEWER_BUILD_ID } from './reviewer-timeout-budget.mjs';
import { closeSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  PROVIDER_OVERLOADED_FAILURE_CLASS,
  REVIEWER_EMPTY_OUTPUT_FAILURE_CLASS,
  ATTESTATION_SIGN_FAILED_FAILURE_CLASS,
  HCP_UNAVAILABLE_FAILURE_CLASS,
  TOKEN_REFRESH_PENDING_FAILURE_CLASS,
  classifyReviewerFailure,
  isReviewerSubprocessTimeout,
} from './adapters/reviewer-runtime/cli-direct/classification.mjs';
import { INFRA_RUNTIME_MISSING_LIBRARY_FAILURE_CLASS } from './runtime-missing-library.mjs';
import {
  computeTokenRefreshHold,
  parseTokenRefreshRefusal,
  resolveTokenRefreshHoldConfig,
} from './token-refresh-hold.mjs';

// Backoff schedule indexed by (consecutive transient failures - 1). Roughly
// exponential but deliberately PLATEAUS at 15 minutes instead of doubling
// unbounded: upstream provider outages resolve on the minutes-to-an-hour
// scale, and an unbounded exponent would leave PRs parked for hours after
// the provider recovered. The counter is clamped to CASCADE_FAILURE_CAP, so
// the last entry is the steady-state retry cadence for real upstream outages.
// Same-head timeouts have a separate bounded budget (CASCADECAP-01).
const CASCADE_BACKOFF_MINUTES = [1, 2, 4, 8, 15];
// Clamp for consecutiveTransientFailures (keeps the counter from growing
// unbounded across a long outage). Doubles as a threshold elsewhere: the
// watcher's reviewer-timeout exhaustion handoff fires when the
// `transientFailureBreakdown['reviewer-timeout']` count reaches this cap
// (see isReviewerTimeoutExhaustedRow in watcher.mjs) — so raising it also
// delays that escalation.
const CASCADE_FAILURE_CAP = 5;
const CASCADE_STATE_DIR = ['data', 'cascade-state'];
const CREDENTIAL_OUTAGE_STATE_DIR = ['data', 'reviewer-credential-outages'];
const CREDENTIAL_OUTAGE_WINDOW_MS = 15 * 60_000;
const CREDENTIAL_OUTAGE_DISTINCT_PR_THRESHOLD = 2;
const CREDENTIAL_OUTAGE_PROBE_INTERVAL_MS = 5 * 60_000;
const CREDENTIAL_OUTAGE_FAILED_PROBE_CAP = 3;

function getCascadeStateDir(rootDir) {
  return join(rootDir, ...CASCADE_STATE_DIR);
}

function getCascadeStatePath(rootDir, { repo, prNumber }) {
  const normalizedPrNumber = Number(prNumber);
  if (!Number.isInteger(normalizedPrNumber) || normalizedPrNumber <= 0) {
    throw new TypeError(`Invalid PR number for cascade state: ${prNumber}`);
  }

  const normalizedRepo = String(repo || '').trim();
  if (!normalizedRepo) {
    throw new TypeError('Repo slug is required for cascade state');
  }

  return join(
    getCascadeStateDir(rootDir),
    `${encodeURIComponent(normalizedRepo)}__${normalizedPrNumber}.json`
  );
}

function readCascadeState(rootDir, { repo, prNumber }) {
  const path = getCascadeStatePath(rootDir, { repo, prNumber });
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function writeCascadeState(rootDir, { repo, prNumber }, state) {
  mkdirSync(getCascadeStateDir(rootDir), { recursive: true });
  const path = getCascadeStatePath(rootDir, { repo, prNumber });
  const tmpPath = `${path}.tmp`;
  const payload = `${JSON.stringify(state, null, 2)}\n`;
  const tmpFd = openSync(tmpPath, 'w');
  try {
    writeFileSync(tmpFd, payload, 'utf8');
    fsyncSync(tmpFd);
  } finally {
    closeSync(tmpFd);
  }
  renameSync(tmpPath, path);
  return state;
}

function clearCascadeState(rootDir, { repo, prNumber }) {
  rmSync(getCascadeStatePath(rootDir, { repo, prNumber }), { force: true });
}

function credentialOutagePath(rootDir, reviewerModel) {
  const model = String(reviewerModel || '').trim().toLowerCase();
  if (!model) throw new TypeError('Reviewer model is required for credential outage state');
  return join(rootDir, ...CREDENTIAL_OUTAGE_STATE_DIR, `${encodeURIComponent(model)}.json`);
}

function readCredentialOutageFile(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function readReviewerCredentialOutage(rootDir, reviewerModel) {
  if (!String(reviewerModel || '').trim()) return null;
  return readCredentialOutageFile(credentialOutagePath(rootDir, reviewerModel));
}

function listRecoveringReviewerRoutes(rootDir) {
  const directory = join(rootDir, ...CREDENTIAL_OUTAGE_STATE_DIR);
  let files;
  try {
    files = readdirSync(directory);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  return files.filter((name) => name.endsWith('.json')).sort().flatMap((name) => {
    const state = readCredentialOutageFile(join(directory, name));
    if ((!state?.active && !state?.exhausted) || !state.reviewerModel) return [];
    return [{
      route: state.reviewerModel,
      status: 'recovering',
      startedAt: state.startedAt ?? null,
      nextProbeAt: state.nextProbeAt ?? null,
      probesExhausted: Boolean(state.exhausted),
      ...(state.lastUnverifiedSuccessAt && { lastUnverifiedSuccessAt: state.lastUnverifiedSuccessAt }),
    }];
  });
}

function writeReviewerCredentialOutage(rootDir, reviewerModel, state) {
  const directory = join(rootDir, ...CREDENTIAL_OUTAGE_STATE_DIR);
  mkdirSync(directory, { recursive: true });
  const path = credentialOutagePath(rootDir, reviewerModel);
  const tmpPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  const fd = openSync(tmpPath, 'wx');
  try {
    writeFileSync(fd, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(tmpPath, path);
  } catch (error) {
    rmSync(tmpPath, { force: true });
    throw error;
  }
  return state;
}

function recordReviewerCredentialFailure(rootDir, {
  reviewerModel,
  repo,
  prNumber,
  failedAt = new Date().toISOString(),
} = {}) {
  const model = String(reviewerModel || '').trim().toLowerCase();
  if (!model) return { active: false, reviewerModel: null, failures: [] };
  const failedAtMs = Date.parse(failedAt);
  const anchorMs = Number.isFinite(failedAtMs) ? failedAtMs : Date.now();
  const previous = readReviewerCredentialOutage(rootDir, model);
  const failures = (Array.isArray(previous?.failures) ? previous.failures : [])
    .filter((entry) => anchorMs - Date.parse(entry.failedAt) <= CREDENTIAL_OUTAGE_WINDOW_MS)
    .filter((entry) => !(entry.repo === repo && Number(entry.prNumber) === Number(prNumber)));
  failures.push({ repo, prNumber: Number(prNumber), failedAt: new Date(anchorMs).toISOString() });
  const distinctPrCount = new Set(failures.map((entry) => `${entry.repo}#${entry.prNumber}`)).size;
  const lastProbeMs = Date.parse(previous?.lastProbeAt);
  const failedProbe = Boolean(previous?.active) && Number.isFinite(lastProbeMs) && anchorMs >= lastProbeMs;
  const probeFailures = Number(previous?.probeFailures || 0) + (failedProbe ? 1 : 0);
  const exhausted = Boolean(previous?.exhausted) || probeFailures >= CREDENTIAL_OUTAGE_FAILED_PROBE_CAP;
  const active = !exhausted && (Boolean(previous?.active) || distinctPrCount >= CREDENTIAL_OUTAGE_DISTINCT_PR_THRESHOLD);
  return writeReviewerCredentialOutage(rootDir, model, {
    reviewerModel: model,
    active,
    exhausted,
    probeFailures,
    ...(previous?.lastUnverifiedSuccessAt && { lastUnverifiedSuccessAt: previous.lastUnverifiedSuccessAt }),
    reason: `reviewer-credential:${model}`,
    startedAt: (active || exhausted) ? (previous?.startedAt || new Date(anchorMs).toISOString()) : null,
    nextProbeAt: active
      ? (
        Date.parse(previous?.nextProbeAt) > anchorMs
          ? previous.nextProbeAt
          : new Date(anchorMs + CREDENTIAL_OUTAGE_PROBE_INTERVAL_MS).toISOString()
      )
      : null,
    failures,
    distinctPrCount,
  });
}

function releaseReviewerCredentialProbe(rootDir, reviewerModel, reservation) {
  if (!reservation?.probe || !reservation.state?.lastProbeAt) return false;
  const state = readReviewerCredentialOutage(rootDir, reviewerModel);
  if (!state?.active || state.lastProbeAt !== reservation.state.lastProbeAt ||
      state.nextProbeAt !== reservation.state.nextProbeAt) return false;
  writeReviewerCredentialOutage(rootDir, reviewerModel, {
    ...state,
    lastProbeAt: null,
    nextProbeAt: reservation.nextProbeAfter,
  });
  return true;
}

function recordUnverifiedReviewerCredentialSuccess(rootDir, reviewerModel, postedAt) {
  if (typeof postedAt !== 'string') return false;
  const postedAtMs = Date.parse(postedAt);
  if (!Number.isFinite(postedAtMs)) return false;
  const state = readReviewerCredentialOutage(rootDir, reviewerModel);
  if (!state?.active || !state.lastProbeAt) return false;
  const lastProbeAtMs = Date.parse(state.lastProbeAt);
  if (!Number.isFinite(lastProbeAtMs)) return false;
  if (postedAtMs < lastProbeAtMs || Date.parse(state.lastUnverifiedSuccessAt) >= lastProbeAtMs) return false;
  writeReviewerCredentialOutage(rootDir, reviewerModel, { ...state, lastUnverifiedSuccessAt: postedAt });
  return true;
}

function clearReviewerCredentialOutage(rootDir, reviewerModel, { postedAtMs, beforeClear } = {}) {
  if (!Number.isFinite(postedAtMs)) return null;
  const state = readReviewerCredentialOutage(rootDir, reviewerModel);
  const latestFailureMs = latestReviewerCredentialFailureMs(state);
  if (latestFailureMs === null || postedAtMs <= latestFailureMs) return null;
  beforeClear?.(state);
  rmSync(credentialOutagePath(rootDir, reviewerModel), { force: true });
  return state;
}

function parseInstantMs(value) {
  if (typeof value === 'number') return value;
  return Date.parse(value);
}

function latestReviewerCredentialFailureMs(state) {
  const holdTimes = Array.isArray(state?.failures)
    ? state.failures
      .map((entry) => parseInstantMs(entry?.failedAt))
      .filter(Number.isFinite)
    : [];
  const startedAtMs = parseInstantMs(state?.startedAt);
  if (Number.isFinite(startedAtMs)) holdTimes.push(startedAtMs);
  return holdTimes.length > 0 ? Math.max(...holdTimes) : null;
}

function shouldPauseReviewerModel(rootDir, reviewerModel, {
  now = new Date(),
  reserve = true,
  probeIntervalMs = CREDENTIAL_OUTAGE_PROBE_INTERVAL_MS,
} = {}) {
  const state = readReviewerCredentialOutage(rootDir, reviewerModel);
  if (!state?.active) return { paused: false, state };

  const nowMs = parseInstantMs(now);
  if (!Number.isFinite(nowMs)) {
    return { paused: true, state, nextProbeAfter: null };
  }

  const intervalMs = Number(probeIntervalMs);
  const boundedIntervalMs = Number.isFinite(intervalMs) && intervalMs > 0
    ? intervalMs
    : CREDENTIAL_OUTAGE_PROBE_INTERVAL_MS;
  const persistedProbeMs = parseInstantMs(state.nextProbeAt);
  const latestFailureMs = latestReviewerCredentialFailureMs(state);
  const lastProbeMs = parseInstantMs(state.lastProbeAt);
  const latestHoldMs = Number.isFinite(lastProbeMs)
    ? Math.max(latestFailureMs ?? -Infinity, lastProbeMs) : latestFailureMs;
  const nextProbeMs = Number.isFinite(persistedProbeMs)
    ? persistedProbeMs
    : Number.isFinite(latestHoldMs)
      ? latestHoldMs + boundedIntervalMs
      : nowMs;
  const nextProbeAfter = isRepresentableInstant(nextProbeMs)
    ? new Date(nextProbeMs).toISOString()
    : null;

  if (!isRepresentableInstant(nextProbeMs) || nowMs >= nextProbeMs) {
    if (!reserve) {
      return { paused: false, state, probe: true, probeDue: true, nextProbeAfter };
    }
    const reservedUntilMs = nowMs + boundedIntervalMs;
    const probeState = writeReviewerCredentialOutage(rootDir, reviewerModel, {
      ...state,
      lastProbeAt: new Date(nowMs).toISOString(),
      nextProbeAt: isRepresentableInstant(reservedUntilMs)
        ? new Date(reservedUntilMs).toISOString()
        : null,
    });
    return { paused: false, state: probeState, probe: true, probeDue: true, nextProbeAfter };
  }

  return { paused: true, state, nextProbeAfter };
}

function resolveCascadeBackoffMinutes(consecutiveCascadeFailures) {
  const index = Math.max(
    0,
    Math.min(CASCADE_BACKOFF_MINUTES.length - 1, Number(consecutiveCascadeFailures || 1) - 1)
  );
  return CASCADE_BACKOFF_MINUTES[index];
}

// `new Date(ms)` is Invalid Date -- and `.toISOString()` on it throws
// RangeError -- outside +/-8.64e15 ms of the epoch.
const MAX_REPRESENTABLE_INSTANT_MS = 8_640_000_000_000_000;

function isRepresentableInstant(ms) {
  return Number.isFinite(ms) && Math.abs(ms) <= MAX_REPRESENTABLE_INSTANT_MS;
}

function normalizeTransientFailureClass(failureClass) {
  const value = String(failureClass || '').trim();
  if (
    value === 'reviewer-model-unresolved' ||
    value === 'cascade' ||
    value === 'oauth-broken' ||
    value === 'cli-resolution-transient' ||
    value === 'reviewer-timeout' ||
    value === 'launchctl-bootstrap' ||
    value === 'quota-exhausted' ||
    value === 'quota-probe-unavailable' ||
    value === 'broker-unavailable' ||
    value === 'reviewer-account-held' ||
    value === 'github-unavailable' ||
    value === 'deploy-wedge' ||
    value === 'reviewer-output' ||
    value === ATTESTATION_SIGN_FAILED_FAILURE_CLASS ||
    value === HCP_UNAVAILABLE_FAILURE_CLASS ||
    value === REVIEWER_EMPTY_OUTPUT_FAILURE_CLASS ||
    value === TOKEN_REFRESH_PENDING_FAILURE_CLASS ||
    value === PROVIDER_OVERLOADED_FAILURE_CLASS ||
    value === INFRA_RUNTIME_MISSING_LIBRARY_FAILURE_CLASS ||
    value === 'agy-identity-unavailable'
  ) {
    return value;
  }
  return 'cascade';
}

function formatTransientFailureBreakdown(breakdown = {}) {
  return Object.entries(breakdown)
    .filter(([, count]) => Number(count) > 0)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([failureClass, count]) => `${failureClass}=${Number(count)}`)
    .join(', ');
}

function recordCascadeFailure(rootDir, {
  repo,
  prNumber,
  failedAt = new Date().toISOString(),
  failureClass = 'cascade',
  failureReason = null,
  nextRetryAfter = null,
  reviewerModel = null,
  headSha = null,
  reviewerBuildId = REVIEWER_BUILD_ID,
  row = null,
} = {}) {
  const previous = readCascadeState(rootDir, { repo, prNumber });
  // SCHEMA SHIM — do not remove while any data/cascade-state/*.json written
  // before the multi-class rename can still exist on a host. Older state
  // files carry `consecutiveCascadeFailures` (cascade was the only tracked
  // class); newer files carry `consecutiveTransientFailures` plus a per-class
  // `transientFailureBreakdown`. Reading new-then-old here means an in-place
  // watcher upgrade continues an in-progress backoff instead of resetting the
  // counter to 0 mid-outage (which would collapse the backoff back to 1m and
  // hammer the still-down provider).
  const previousCount = Number(
    previous?.consecutiveTransientFailures ?? previous?.consecutiveCascadeFailures ?? 0
  );
  const consecutiveTransientFailures = Math.min(previousCount + 1, CASCADE_FAILURE_CAP);
  const backoffMinutes = resolveCascadeBackoffMinutes(consecutiveTransientFailures);
  // Accept BOTH shapes of failure timestamp. Callers in this repo pass a
  // canonical ISO string, but epoch milliseconds is the conventional JS
  // timestamp, and `Date.parse(1755000000000)` stringifies its argument first
  // and returns NaN -- so a future caller handing us `Date.now()` directly
  // would have its explicit timestamp silently discarded and the backoff
  // re-anchored to processing time.
  const parsedFailedAtMs = typeof failedAt === 'number' ? failedAt : Date.parse(failedAt);
  const backoffWindowMs = backoffMinutes * 60_000;
  // Anchor on `now` when the caller hands us a timestamp we cannot turn into a
  // hold: both this value and the hold derived from it feed a
  // `new Date(...).toISOString()` that would otherwise throw RangeError inside
  // the watcher's failure-settle path -- i.e. a bad timestamp would crash the
  // very code trying to record a failure. `Date.parse` already rejects
  // out-of-range date STRINGS, but a numeric caller can hand us a finite value
  // past the +/-8.64e15ms Date range (or one that only overflows once the
  // backoff is added), so both instants are range-checked here.
  const failedAtUsable =
    isRepresentableInstant(parsedFailedAtMs)
    && isRepresentableInstant(parsedFailedAtMs + backoffWindowMs);
  const failedAtMs = failedAtUsable ? parsedFailedAtMs : Date.now();
  // The PR-level hold is ALWAYS the backoff this function just computed. A
  // caller-supplied `nextRetryAfter` (a provider quota reset) is a hint about
  // one PROVIDER; this state is reviewer-AGNOSTIC and holds the PR against
  // EVERY eligible reviewer, so letting it set the hold is wrong in both
  // directions:
  //
  //   too long  -- observed 2026-08-23: the codex weekly cap wrote
  //                nextRetryAfter=2026-08-27T04:38Z onto agent-os#5715 and
  //                adversarial-review#892 while backoffMinutes was 2. Both PRs
  //                were held for FOUR DAYS against gemini, which was uncapped
  //                and idle; the review lane went silent and the merge backlog
  //                froze.
  //   too short -- a provider that reports a near-immediate reset (or a stale
  //                one already in the past) would drop the hold below the
  //                exponential schedule, so `consecutiveTransientFailures`
  //                would climb while the PR tight-loops against the reviewer
  //                network -- exactly what the backoff exists to prevent.
  //
  // Provider outages already have their own, correct gate: the provider
  // suspension surfaced by `hq fleet quota status`, which blocks only the
  // capped classes and leaves the rest serving. The provider's own estimate is
  // kept as `providerRetryAfter` for diagnosis and never gates.
  const backoffRetryAfterMs = failedAtMs + backoffWindowMs;
  const retryAfter = new Date(backoffRetryAfterMs).toISOString();
  const normalizedFailureClass = normalizeTransientFailureClass(failureClass);
  const transientFailureBreakdown = previous?.transientFailureBreakdown
    ? { ...previous.transientFailureBreakdown }
    : {};
  // Second half of the shim: fold a legacy cascade-only count into the
  // breakdown map exactly once (only when no breakdown exists yet), so the
  // per-class totals — including the reviewer-timeout count that gates the
  // watcher's exhaustion handoff — stay monotonic across the schema change.
  if (!previous?.transientFailureBreakdown && Number(previous?.consecutiveCascadeFailures) > 0) {
    transientFailureBreakdown.cascade = Number(previous.consecutiveCascadeFailures);
  }
  transientFailureBreakdown[normalizedFailureClass] = Number(
    transientFailureBreakdown[normalizedFailureClass] || 0
  ) + 1;
  // Per-MODEL counts, alongside the reviewer-agnostic map above.
  //
  // The flat `transientFailureBreakdown` is deliberately reviewer-agnostic
  // because the PR-level HOLD is: a wedged PR should back off against every
  // eligible reviewer. But `reviewerExecFailureSignal` also reads it to decide
  // whether to route a SPECIFIC model away, and that is a model-specific
  // question being answered with model-agnostic data.
  //
  // Observed 2026-09-20: claude failed `quota-exhausted` twice on a PR, which
  // set breakdown['quota-exhausted']=2; the next selection of GEMINI then read
  // that same 2 against a threshold of 2 and failed gemini out with
  // `gemini class=quota-exhausted count=2/2`. Gemini was selected 1852 times
  // and produced ZERO reviews in six hours while claude carried the whole lane.
  // This is the same cross-model freeze already documented above for the
  // 2026-08-23 codex-cap incident, arriving through the failure COUNT instead
  // of the retry TIME that was fixed then.
  const normalizedModel = String(reviewerModel || '').trim().toLowerCase();
  const transientFailureBreakdownByModel = previous?.transientFailureBreakdownByModel
    ? { ...previous.transientFailureBreakdownByModel }
    : {};
  if (normalizedModel) {
    const modelCounts = { ...(transientFailureBreakdownByModel[normalizedModel] || {}) };
    modelCounts[normalizedFailureClass] = Number(modelCounts[normalizedFailureClass] || 0) + 1;
    transientFailureBreakdownByModel[normalizedModel] = modelCounts;
  }
  // Settle a scoped build/re-arm reset even when the attempt did not time out.
  // Otherwise later retries either lose the re-arm or keep rediscovering the
  // same build change. Only actual timeouts spend the timeout allowance.
  const timeout = headSha
    ? reviewerTimeoutBudget(previous, { headSha, reviewerBuildId, row }) : null;
  const timeoutIncrement = normalizedFailureClass === 'reviewer-timeout' ? 1 : 0;
  return writeCascadeState(rootDir, { repo, prNumber }, {
    ...(timeout ? { reviewerTimeout: {
      headSha, reviewerBuildId, count: timeout.count + timeoutIncrement, total: timeout.total + timeoutIncrement,
      limit: timeout.limit, rearmAt: timeout.rearmAt,
      lastTimeoutAt: timeoutIncrement ? new Date(failedAtMs).toISOString() : timeout.lastTimeoutAt,
    } } : previous?.reviewerTimeout ? { reviewerTimeout: previous.reviewerTimeout } : {}),
    consecutiveTransientFailures,
    transientFailureBreakdown,
    transientFailureBreakdownByModel,
    lastFailureModel: normalizedModel || previous?.lastFailureModel || null,
    lastFailureClass: normalizedFailureClass,
    lastFailureReason: typeof failureReason === 'string' && failureReason.trim()
      ? failureReason.trim()
      : null,
    // Normalized against the SAME anchor `retryAfter` was derived from. When
    // the caller hands us an unusable (or null) timestamp we already fall back
    // to `Date.now()` above; writing the raw value here instead would put a
    // non-ISO string -- or drop the key entirely -- into durable state that
    // `review-pipeline-health` republishes verbatim as the `since` field, and
    // would make `since` disagree with the `retryAfter` computed beside it.
    // A usable numeric timestamp is honored for the hold but still rendered as
    // ISO here, for the same reason: `since` must stay a parseable timestamp
    // STRING for those consumers. Only a usable string is passed through
    // byte-for-byte, so good input is never rewritten.
    lastFailureAt: failedAtUsable && typeof failedAt === 'string'
      ? failedAt
      : new Date(failedAtMs).toISOString(),
    nextRetryAfter: retryAfter,
    // Diagnostic only -- never gates. Preserved so an operator can still see
    // when the provider itself said it would recover. Omitting the key CLEARS
    // it: this object is the complete next state and `writeCascadeState`
    // replaces the whole file, so a later failure with no provider hint cannot
    // inherit an earlier failure's window. Do not turn this write into a merge
    // over `previous` -- that would attribute a stale quota reset to an
    // unrelated failure class. Only the fields explicitly carried forward
    // above (the counters and breakdown) survive across failures.
    //
    // Recorded whenever the caller supplied a hint, INCLUDING when it happens
    // to equal the computed hold. Suppressing the redundant case saved a few
    // bytes but made the key's absence ambiguous: an operator checking
    // `providerRetryAfter` to confirm the provider reported a reset would find
    // it mysteriously missing on the one failure where the two clocks agreed.
    // Absence means exactly one thing -- the caller passed no provider hint.
    ...(nextRetryAfter ? { providerRetryAfter: nextRetryAfter } : {}),
    backoffMinutes,
    // TOKDZ-01: carried forward so a PR whose token-refresh hold already hit
    // its bound keeps routing away from that reviewer when the fallback
    // reviewer then fails transiently, instead of starting a fresh hold on the
    // still-unrotated token. It expires on its own (tokenRefreshHoldExhausted
    // ignores a stale hold) and clearCascadeState drops it on success.
    ...(previous?.tokenRefreshHold ? { tokenRefreshHold: previous.tokenRefreshHold } : {}),
  });
}

// TOKDZ-01: record a `token-refresh-pending` refusal as a bounded hold. The
// counters and breakdown are written exactly as for any transient failure (so
// health reporting and diagnosis see the refusal), then the PR-level hold is
// moved from the backoff schedule to the next expected token rotation.
//
// This is the one writer allowed to set `nextRetryAfter` past the backoff
// schedule, and it is bounded on both sides: never earlier than the backoff
// floor (a late bridge cannot tight-loop the PR) and never later than
// `tokenRefreshHold.maxHoldUntil` (after which route selection re-routes the
// PR to another reviewer). The unbounded provider-hint holds rejected in
// recordCascadeFailure above cannot happen here.
function recordTokenRefreshHold(rootDir, {
  repo,
  prNumber,
  failedAt = new Date().toISOString(),
  failureReason = null,
  refusalText = '',
  reviewerModel = 'claude',
  config = resolveTokenRefreshHoldConfig(),
} = {}) {
  const previousHold = readCascadeState(rootDir, { repo, prNumber })?.tokenRefreshHold || null;
  const state = recordCascadeFailure(rootDir, {
    repo,
    prNumber,
    failedAt,
    failureClass: TOKEN_REFRESH_PENDING_FAILURE_CLASS,
    failureReason,
    reviewerModel,
  });
  const hold = computeTokenRefreshHold({
    previousHold,
    failureAtMs: Date.parse(state.lastFailureAt),
    floorMs: Date.parse(state.nextRetryAfter),
    refusal: parseTokenRefreshRefusal(refusalText),
    reviewerModel,
    config,
  });
  return writeCascadeState(rootDir, { repo, prNumber }, {
    ...state,
    nextRetryAfter: hold.holdUntil,
    tokenRefreshHold: hold,
  });
}

function markCascadeCapExhaustedAlerted(rootDir, {
  repo,
  prNumber,
  alertedAt = new Date().toISOString(),
  failureClass = null,
  attempts = null,
  cap = null,
  reason = null,
} = {}) {
  const previous = readCascadeState(rootDir, { repo, prNumber }) || {};
  if (previous.capExhaustedAlertedAt) {
    return { marked: false, state: previous };
  }
  const state = {
    ...previous,
    capExhaustedAlertedAt: alertedAt,
    capExhaustedAlert: {
      failureClass: failureClass || previous.lastFailureClass || null,
      attempts: Number.isFinite(Number(attempts)) ? Number(attempts) : null,
      cap: Number.isFinite(Number(cap)) ? Number(cap) : null,
      reason: reason || previous.lastFailureReason || null,
    },
  };
  return { marked: true, state: writeCascadeState(rootDir, { repo, prNumber }, state) };
}

function markOperatorDecisionRequiredAlerted(rootDir, {
  repo,
  prNumber,
  headSha,
  alertedAt = new Date().toISOString(),
  reason = null,
} = {}) {
  // Keyed on head sha: a PR that lands in `remediation-stopped` alerts ONCE per
  // head, and a fresh push re-arms it. Without the key an operator gets one
  // alert for the lifetime of the PR no matter how many times it is revised;
  // with no dedupe at all the watcher pages on every poll.
  const previous = readCascadeState(rootDir, { repo, prNumber }) || {};
  const targetHead = headSha || null;
  if (previous.operatorDecisionAlertedHeadSha === targetHead) {
    return { marked: false, state: previous };
  }
  const state = {
    ...previous,
    operatorDecisionAlertedHeadSha: targetHead,
    operatorDecisionAlertedAt: alertedAt,
    operatorDecisionAlert: { reason: reason || null },
  };
  return { marked: true, state: writeCascadeState(rootDir, { repo, prNumber }, state) };
}

function hasOperatorDecisionRequiredAlerted(rootDir, {
  repo,
  prNumber,
  headSha,
} = {}) {
  const state = readCascadeState(rootDir, { repo, prNumber }) || {};
  return state.operatorDecisionAlertedHeadSha === (headSha || null);
}

// GitHub admission is a scheduling deferral, not a provider failure. Preserve
// counters and use the exact bucket reset, without charging either retry budget.
function recordReviewerBudgetDeferral(rootDir, { repo, prNumber, reviewerModel, resetAt, failedAt }) {
  const previous = readCascadeState(rootDir, { repo, prNumber }) || {};
  return writeCascadeState(rootDir, { repo, prNumber }, {
    ...previous, lastFailureClass: 'github-budget-deferred', lastFailureAt: failedAt,
    lastFailureReason: `GitHub budget deferred until ${resetAt}`,
    lastFailureModel: normalizeReviewerModel(reviewerModel) || null, nextRetryAfter: resetAt,
  });
}

function shouldBackoffReviewerSpawn(rootDir, { repo, prNumber, reviewerModel = null, now = new Date().toISOString() }) {
  const state = readCascadeState(rootDir, { repo, prNumber });
  if (!state?.nextRetryAfter) {
    return { shouldBackoff: false, state: null };
  }

  // The existing routing policy may select a healthy alternate. A deferred
  // preferred reviewer must not hold that alternate until its own reset.
  const selectedModel = normalizeReviewerModel(reviewerModel);
  const deferredModel = normalizeReviewerModel(state.lastFailureModel);
  if (state.lastFailureClass === 'github-budget-deferred' && selectedModel
    && deferredModel && selectedModel !== deferredModel) {
    return { shouldBackoff: false, state };
  }
  const nowMs = Date.parse(now);
  const nextRetryMs = Date.parse(state.nextRetryAfter);
  if (!Number.isFinite(nowMs) || !Number.isFinite(nextRetryMs)) {
    return { shouldBackoff: true, state };
  }

  if (nowMs >= nextRetryMs) {
    return { shouldBackoff: false, state };
  }

  return { shouldBackoff: true, state };
}

export {
  CASCADE_FAILURE_CAP,
  ATTESTATION_SIGN_FAILED_FAILURE_CLASS,
  HCP_UNAVAILABLE_FAILURE_CLASS,
  PROVIDER_OVERLOADED_FAILURE_CLASS,
  REVIEWER_EMPTY_OUTPUT_FAILURE_CLASS,
  classifyReviewerFailure,
  clearCascadeState,
  clearReviewerCredentialOutage,
  formatTransientFailureBreakdown,
  getCascadeStatePath,
  hasOperatorDecisionRequiredAlerted,
  markCascadeCapExhaustedAlerted,
  markOperatorDecisionRequiredAlerted,
  isReviewerSubprocessTimeout,
  listRecoveringReviewerRoutes,
  recordUnverifiedReviewerCredentialSuccess,
  readCascadeState,
  readReviewerCredentialOutage,
  recordCascadeFailure,
  recordReviewerBudgetDeferral,
  recordReviewerCredentialFailure,
  recordTokenRefreshHold,
  releaseReviewerCredentialProbe,
  resolveCascadeBackoffMinutes,
  shouldBackoffReviewerSpawn,
  shouldPauseReviewerModel,
};
