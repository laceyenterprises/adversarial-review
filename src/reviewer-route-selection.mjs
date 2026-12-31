import { QUOTA_EXHAUSTED_FAILURE_CLASS, quotaHoldDecision } from './quota-exhaustion.mjs';
import { infraRecoverableFailureClass, reviewPopulationFailureClass } from './reviewer-failure-classification.mjs';
import { resolveGeminiReviewerModeWithSource } from './role-config.mjs';
import { readCascadeState } from './reviewer-cascade.mjs';
import { tokenRefreshHoldExhausted } from './token-refresh-hold.mjs';
import {
  isCrossModelReviewWaived,
  reviewerRefusesBuilder,
  normalizeBuilderClass,
} from './adapters/subject/github-pr/routing.mjs';
import {
  afhReviewerFallbackDecision,
  applyAfhReviewerFallbackDecision,
  reviewerModelGrounding,
} from './afh-reviewer-fallback.mjs';

export function invalidateReviewerRouteCache(reason = 'operator-resume', logger = console) {
  const removed = 0;
  logger?.info?.(`[watcher] reviewer-route-cache invalidated reason=${reason} removed=0 disabled=true`);
  return removed;
}

// Quota-exhausted fallback backoff, replicated verbatim from watcher.mjs (its
// copy stays for the other watcher call sites); a module-load env read, so both
// resolve identically.
const DEFAULT_QUOTA_EXHAUSTED_BACKOFF_MS = 15 * 60 * 1000;
function resolveQuotaExhaustedBackoffMs(env = process.env) {
  const raw = env.ADVERSARIAL_QUOTA_EXHAUSTED_FALLBACK_BACKOFF_MS;
  if (raw == null || String(raw).trim() === '') return DEFAULT_QUOTA_EXHAUSTED_BACKOFF_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_QUOTA_EXHAUSTED_BACKOFF_MS;
  return Math.floor(parsed);
}
const QUOTA_EXHAUSTED_BACKOFF_MS = resolveQuotaExhaustedBackoffMs();

// Review-population retry config, replicated verbatim from watcher.mjs (its copy
// stays for the other watcher call sites).
const DEFAULT_REVIEW_POPULATION_RETRY_CONFIG = Object.freeze({
  maxAttempts: 1,
  backoffSeconds: 45,
});
function normalizeReviewPopulationRetryConfig(config = {}) {
  const maxAttempts = Number(config.maxAttempts);
  const backoffSeconds = Number(config.backoffSeconds);
  return {
    maxAttempts: Number.isInteger(maxAttempts) && maxAttempts >= 0
      ? maxAttempts
      : DEFAULT_REVIEW_POPULATION_RETRY_CONFIG.maxAttempts,
    backoffSeconds: Number.isFinite(backoffSeconds) && backoffSeconds >= 0
      ? Math.floor(backoffSeconds)
      : DEFAULT_REVIEW_POPULATION_RETRY_CONFIG.backoffSeconds,
  };
}

const REVIEWER_TIMEOUT_FALLBACK_ROUTE_BY_MODEL = {
  claude: {
    reviewerModel: 'claude',
    botTokenEnv: 'GH_CLAUDE_REVIEWER_TOKEN',
  },
  codex: {
    reviewerModel: 'codex',
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
  },
  gemini: {
    reviewerModel: 'gemini',
    botTokenEnv: 'GH_GEMINI_REVIEWER_TOKEN',
  },
};

// Raised 3 -> 6 alongside the dead-reviewer fast path in
// reviewer-orphan-reconcile.mjs (shouldReconcileStaleReviewerSession): that fast
// path can now surface a provably-dead reviewer's stuck `reviewing` claim for
// reconcile BEFORE its ~20-min lease expires, so a backlog of such claims (e.g.
// several remediation heads whose reviewers died) must not be starved by too
// tight a per-poll cap. Kept modest so the per-poll GitHub head-probe cost this
// cap exists to bound stays bounded.
const DEFAULT_STALE_REVIEWER_RECONCILE_PER_POLL = 6;
const DEFAULT_REVIEWER_TIMEOUT_FALLBACK_THRESHOLD = 2;
const DEFAULT_REVIEWER_EXEC_FALLBACK_THRESHOLD = 2;
// `token-refresh-pending` is deliberately absent (TOKDZ-01). A refusal waiting
// on a broker token rotation is a bounded hold: counting refusals here re-routed
// the PR after two of them, minutes before any rotation could land. It re-routes
// only once the hold outlives its bound (`tokenRefreshHoldExhausted`).
const REVIEWER_EXEC_FALLBACK_FAILURE_CLASSES = Object.freeze([
  'cascade',
  'reviewer-timeout',
  'launchctl-bootstrap',
  'reviewer-command-failed',
  'oauth-broken',
  'quota-exhausted',
  'provider-overloaded',
]);

const LAST_RESORT_REVIEWER_BY_BUILDER_CLASS = Object.freeze({
  codex: 'codex',
  'claude-code': 'claude',
  'clio-agent': 'codex',
});

export function resolveReviewerTimeoutFallbackThreshold(env = process.env) {
  const raw = env.ADVERSARIAL_REVIEW_TIMEOUT_FALLBACK_THRESHOLD;
  if (raw === undefined || raw === null || raw === '') return DEFAULT_REVIEWER_TIMEOUT_FALLBACK_THRESHOLD;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) return DEFAULT_REVIEWER_TIMEOUT_FALLBACK_THRESHOLD;
  return parsed;
}

function resolveReviewerTimeoutFallbackModel(env = process.env) {
  const raw = String(env.ADVERSARIAL_REVIEW_TIMEOUT_FALLBACK_MODEL || 'off').trim().toLowerCase();
  if (raw === '0' || raw === 'false' || raw === 'off' || raw === 'none') return null;
  if (raw === 'claude' || raw === 'codex' || raw === 'gemini') return raw;
  return null;
}

export function resolveReviewerExecFallbackThreshold(env = process.env) {
  const raw = env.AGENT_OS_REVIEWER_EXEC_FALLBACK_THRESHOLD
    ?? env.ADVERSARIAL_REVIEWER_EXEC_FALLBACK_THRESHOLD;
  if (raw === undefined || raw === null || raw === '') return DEFAULT_REVIEWER_EXEC_FALLBACK_THRESHOLD;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) return DEFAULT_REVIEWER_EXEC_FALLBACK_THRESHOLD;
  return parsed;
}

function normalizeReviewerAttribution(value) {
  return String(value || '').trim().toLowerCase();
}

function rowReviewerMatches(row, expectedReviewerModel) {
  const expected = normalizeReviewerAttribution(expectedReviewerModel);
  if (!expected) return true;
  const candidates = [
    row?.reviewer,
    row?.reviewer_model,
    row?.reviewerModel,
    row?.reviewer_class,
  ].map(normalizeReviewerAttribution).filter(Boolean);
  return candidates.some((candidate) => candidate === expected);
}

function reviewerRouteForModel(model) {
  const normalized = normalizeReviewerAttribution(model);
  return REVIEWER_TIMEOUT_FALLBACK_ROUTE_BY_MODEL[normalized] || null;
}

// Count failures of `failureClass` attributable to `reviewerModel`.
//
// The routing decision this feeds is model-specific: "has THIS model failed
// enough that we should route away from it?". The flat
// `transientFailureBreakdown` cannot answer that — it is reviewer-agnostic by
// design (it drives the PR-level hold, which correctly applies to every
// reviewer). Reading it here blamed one model for another's failures: claude
// failing `quota-exhausted` twice routed GEMINI away on the next selection
// (`gemini class=quota-exhausted count=2/2`), and gemini produced zero reviews
// in six hours while being selected 1852 times.
//
// Falls back to the flat map when no per-model data exists for this subject, so
// cascade-state files written before this change keep their existing
// (conservative) behaviour instead of resetting counts to zero mid-outage.
//
// Mixed state is possible during rolling upgrades or from writer paths that
// still lack a model. In that case, charge this model for its own attributed
// count plus only the flat-map remainder not already accounted for by any
// model. That keeps claude's known failures from routing gemini away while
// preserving real fallback-eligible failures written by flat-only callers.
function reviewerExecFailureCount(cascadeState, failureClass, reviewerModel = null) {
  const byModel = cascadeState?.transientFailureBreakdownByModel;
  if (byModel && typeof byModel === 'object' && Object.keys(byModel).length > 0) {
    const key = String(reviewerModel || '').trim().toLowerCase();
    if (!key) return 0;
    const modelCount = Number(byModel?.[key]?.[failureClass] || 0);
    const attributedCount = Object.values(byModel).reduce((sum, counts) => (
      sum + Number(counts?.[failureClass] || 0)
    ), 0);
    const flatCount = Number(cascadeState?.transientFailureBreakdown?.[failureClass] || 0);
    const unattributedCount = Math.max(0, flatCount - attributedCount);
    return modelCount + unattributedCount;
  }
  return Number(cascadeState?.transientFailureBreakdown?.[failureClass] || 0);
}

function reviewerExecFailureSignal({ cascadeState, currentRow, reviewerModel = null }) {
  const candidates = [];
  const normalizedModel = String(reviewerModel || '').trim().toLowerCase();
  const byModel = cascadeState?.transientFailureBreakdownByModel;
  const hasPerModel = Boolean(byModel && typeof byModel === 'object' && Object.keys(byModel).length > 0);
  // `lastFailureClass` is only evidence about THIS model when the recorded
  // failure came from it. With per-model data available, a last failure by a
  // different model must not prioritise a class against this one.
  const lastFailureModel = String(cascadeState?.lastFailureModel || '').trim().toLowerCase();
  const lastFailureBelongsToModel = !hasPerModel
    || !normalizedModel
    || !lastFailureModel
    || lastFailureModel === normalizedModel;
  const lastFailureClass = lastFailureBelongsToModel
    && REVIEWER_EXEC_FALLBACK_FAILURE_CLASSES.includes(cascadeState?.lastFailureClass)
    ? cascadeState.lastFailureClass
    : null;
  const rowRecoverableFailureClass = infraRecoverableFailureClass(currentRow);
  const rowFailureClass = REVIEWER_EXEC_FALLBACK_FAILURE_CLASSES.includes(rowRecoverableFailureClass)
    ? rowRecoverableFailureClass
    : null;

  // Row-level command failures charge infra_auto_recover_attempts when the
  // retry is claimed, so a row sitting after its first failure has 0, after its
  // second same-head failure has 1. Add one to express actual consecutive
  // failures for the threshold check without falling back on the first failure.
  if (rowFailureClass) {
    candidates.push({
      failureClass: rowFailureClass,
      failureCount: Number(currentRow?.infra_auto_recover_attempts || 0) + 1,
      priority: 3,
    });
  }

  for (const failureClass of REVIEWER_EXEC_FALLBACK_FAILURE_CLASSES) {
    const failureCount = reviewerExecFailureCount(cascadeState, failureClass, reviewerModel);
    if (failureCount <= 0) continue;
    candidates.push({
      failureClass,
      failureCount,
      priority: failureClass === lastFailureClass ? 2 : 1,
    });
  }

  if (candidates.length === 0) return { failureClass: null, failureCount: 0 };
  candidates.sort((left, right) => (
    (right.failureCount - left.failureCount)
    || (right.priority - left.priority)
    || left.failureClass.localeCompare(right.failureClass)
  ));
  return {
    failureClass: candidates[0].failureClass,
    failureCount: candidates[0].failureCount,
  };
}

function currentRowHeadMatches(row, headSha) {
  if (!row || !headSha) return false;
  const expected = String(headSha || '');
  return [
    row.reviewer_head_sha,
    row.revision_ref,
    row.head_sha,
  ].some((candidate) => String(candidate || '') === expected);
}

function sameHeadExecFailureMeetsThreshold({ currentRow, headSha, reviewerModel, signal, threshold }) {
  return threshold > 0
    && currentRowHeadMatches(currentRow, headSha)
    && rowReviewerMatches(currentRow, reviewerModel)
    && Boolean(signal.failureClass)
    && signal.failureCount >= threshold;
}

function codexQuotaFailureOnDifferentAccount({ currentRow, reviewerModel, signal, codexBrokerProvider }) {
  return reviewerModel === 'codex' && codexBrokerProvider
    && signal.failureClass === 'quota-exhausted'
    && (currentRow?.codex_broker_provider || 'codex') !== codexBrokerProvider;
}

export function reviewerExecFailureBlocksSpill({
  cascadeState, currentRow, headSha, reviewerModel, codexBrokerProvider, env = process.env,
}) {
  const signal = reviewerExecFailureSignal({ cascadeState, currentRow, reviewerModel });
  if (codexQuotaFailureOnDifferentAccount({
    currentRow, reviewerModel, signal, codexBrokerProvider,
  })) return false;
  return sameHeadExecFailureMeetsThreshold({
    currentRow,
    headSha,
    reviewerModel,
    signal,
    threshold: resolveReviewerExecFallbackThreshold(env),
  });
}

function modelMayReviewBuilder(model, builderClass) {
  if (normalizeReviewerAttribution(model) === 'gemini') {
    return builderClass !== 'gemini';
  }
  return !isCrossModelReviewWaived(builderClass, model);
}

function candidateReviewerModelsForExecFallback({ baseRoute, builderClass }) {
  const excludedReviewerModels = baseRoute?.excludedReviewerModels || [];
  const seen = new Set();
  const candidates = [];
  const push = (model, { sameModelLastResort = false } = {}) => {
    const normalized = normalizeReviewerAttribution(model);
    if (!normalized || seen.has(normalized)) return;
    // GEMINIREMEDIATE-01: a model that wrote part of this head cannot review it.
    if (excludedReviewerModels.some((model) => normalizeReviewerAttribution(model) === normalized)) return;
    if (reviewerRefusesBuilder(builderClass, normalized)) return;
    if (!sameModelLastResort && !modelMayReviewBuilder(normalized, builderClass)) return;
    seen.add(normalized);
    candidates.push({ reviewerModel: normalized, sameModelLastResort });
  };
  push(baseRoute?.geminiReviewerSelection?.replacedReviewerModel);
  push(baseRoute?.timeoutFallback?.fromReviewerModel);
  for (const model of ['claude', 'codex', 'gemini']) push(model);
  const normalizedBuilder = normalizeBuilderClass(builderClass);
  const builderLastResort = LAST_RESORT_REVIEWER_BY_BUILDER_CLASS[normalizedBuilder] || null;
  if (builderLastResort) push(builderLastResort, { sameModelLastResort: true });
  return candidates.filter(({ reviewerModel, sameModelLastResort }) => (
    reviewerModel !== normalizeReviewerAttribution(baseRoute?.reviewerModel) &&
    reviewerRouteForModel(reviewerModel) &&
    (
      sameModelLastResort ||
      modelMayReviewBuilder(reviewerModel, builderClass)
    )
  ));
}

// GMW-02 fallback signal. `reviewer.gemini.mode=fallback` selects gemini only
// when the assigned primary reviewer is quota-capped. We reuse the HRR
// quota-exhaustion signal, but only when the failed row is attributed to the
// primary reviewer Gemini would replace. If Gemini already handled a retry and
// then hit quota, the row must remain on the normal quota hold instead of
// recursively selecting Gemini again.
export function primaryReviewerQuotaCappedForRow(row, { nowMs = null, expectedReviewerModel = null } = {}) {
  if (!row || !['failed', 'skipped'].includes(row.review_status)) return false;
  if (!rowReviewerMatches(row, expectedReviewerModel)) return false;
  if (infraRecoverableFailureClass(row) !== QUOTA_EXHAUSTED_FAILURE_CLASS) return false;
  if (row.review_status === 'skipped') return true;
  return quotaHoldDecision(row, {
    nowMs,
    fallbackBackoffMs: QUOTA_EXHAUSTED_BACKOFF_MS,
  }).hold;
}

export function shouldBypassPrimaryReviewerQuotaHold(route, row = null) {
  if (route?.reviewerModel === 'codex' && route.codexBrokerProvider && !route.codexAccountHold) {
    return (row?.codex_broker_provider || 'codex') !== route.codexBrokerProvider;
  }
  if (route?.reviewerModel === 'grok') {
    const selection = route.grokReviewerSelection;
    return route.botTokenEnv === 'GH_GROK_REVIEWER_TOKEN'
      && ((selection?.mode === 'fallback' && selection.reason === 'primary-reviewer-quota-capped')
        || (selection?.mode === 'always-on' && selection.reason === 'always-on-base-route'))
      && (!row || rowReviewerMatches(row, selection.replacedReviewerModel));
  }
  if (row && !rowReviewerMatches(row, route?.geminiReviewerSelection?.replacedReviewerModel)) {
    return false;
  }
  const reason = route?.geminiReviewerSelection?.reason;
  return (
    route?.reviewerModel === 'gemini'
    && route?.botTokenEnv === 'GH_GEMINI_REVIEWER_TOKEN'
    && (
      (
        route?.geminiReviewerSelection?.mode === 'fallback'
        && reason === 'primary-reviewer-quota-capped'
      )
      || (
        route?.geminiReviewerSelection?.mode === 'always-on'
        && reason === 'always-on-third-reviewer'
      )
    )
  );
}

export function reviewPopulationRetryDecision(row, {
  config = DEFAULT_REVIEW_POPULATION_RETRY_CONFIG,
  headSha = null,
  nowMs = Date.now(),
} = {}) {
  const failureClass = reviewPopulationFailureClass(row);
  if (!row || row.review_status !== 'failed' || !failureClass) {
    return { matched: false, retryable: false, action: 'not-population-failure', failureClass: null };
  }
  const normalized = normalizeReviewPopulationRetryConfig(config);
  const storedHead = row.review_population_retry_head_sha || null;
  const sameHead = String(storedHead || '') === String(headSha || '');
  const attempts = sameHead ? Number(row.review_population_retry_attempts || 0) : 0;
  if (normalized.maxAttempts <= 0) {
    return {
      matched: true,
      retryable: false,
      action: 'exhausted',
      failureClass,
      attempts,
      maxAttempts: normalized.maxAttempts,
      backoffSeconds: normalized.backoffSeconds,
    };
  }
  if (attempts >= normalized.maxAttempts) {
    return {
      matched: true,
      retryable: false,
      action: 'exhausted',
      failureClass,
      attempts,
      maxAttempts: normalized.maxAttempts,
      backoffSeconds: normalized.backoffSeconds,
    };
  }
  const backoffMs = normalized.backoffSeconds * 1000;
  const anchorMs = Date.parse(row.failed_at || row.last_attempted_at || '');
  const waitUntilMs = Number.isFinite(anchorMs) ? anchorMs + backoffMs : nowMs;
  if (backoffMs > 0 && waitUntilMs > nowMs) {
    return {
      matched: true,
      retryable: false,
      action: 'wait',
      failureClass,
      attempts,
      maxAttempts: normalized.maxAttempts,
      backoffSeconds: normalized.backoffSeconds,
      waitUntilMs,
    };
  }
  return {
    matched: true,
    retryable: true,
    action: 'retry',
    failureClass,
    attempts,
    maxAttempts: normalized.maxAttempts,
    backoffSeconds: normalized.backoffSeconds,
  };
}

export function resolveGeminiReviewerModeForWatcher({
  env = process.env,
  resolver = resolveGeminiReviewerModeWithSource,
} = {}) {
  try {
    const resolved = resolver({ env });
    if (typeof resolved === 'string') {
      return {
        mode: resolved,
        error: null,
        source: 'unknown',
        sourceDetail: null,
        rawValue: resolved,
        topPath: null,
      };
    }
    return { ...resolved, error: null };
  } catch (err) {
    return {
      mode: 'off',
      error: err,
      source: 'default',
      sourceDetail: 'fail-closed',
      rawValue: 'off',
      topPath: null,
    };
  }
}

// AFH-04 — apply the ordered codex → gemini → claude(last-resort) reviewer
// fallback on top of an already-resolved (gemini-layered) route. Pure: the
// caller supplies the AFH-02 grounding snapshot; a null/unavailable snapshot
// returns `baseRoute` untouched, which is the fail-open contract.
export function applyAfhReviewerRouteForAttempt({
  subject = null,
  baseRoute,
  grounding = null,
  quotaProbeUnavailable = false,
  geminiReviewerMode = null,
  grokReviewerMode,
  routeTable = baseRoute?.routeTable,
} = {}) {
  const decision = afhReviewerFallbackDecision({
    builderClass: subject?.builderClass || baseRoute?.builderClass || null,
    baseRoute,
    grounding,
    quotaProbeUnavailable,
    geminiReviewerMode,
    grokReviewerMode,
    ...(routeTable ? { routeTable } : {}),
  });
  return { decision, route: applyAfhReviewerFallbackDecision(baseRoute, decision) };
}

export function selectReviewerRouteForAttempt({
  subject,
  baseRoute,
  rootDir,
  repoPath,
  prNumber,
  currentRow = null,
  headSha = null,
  env = process.env,
  afhGrounding = null,
  nowMs = Date.now(),
}) {
  const cascadeState = readCascadeState(rootDir, { repo: repoPath, prNumber });
  const builderClass = subject?.builderClass || baseRoute.builderClass || null;
  const execThreshold = resolveReviewerExecFallbackThreshold(env);
  const tokenHold = cascadeState?.tokenRefreshHold || null;
  const tokenHoldExhausted = tokenRefreshHoldExhausted(tokenHold, {
    reviewerModel: baseRoute?.reviewerModel || null,
    nowMs,
  });
  const execFailureSignal = tokenHoldExhausted
    ? { failureClass: 'token-refresh-pending', failureCount: Number(tokenHold.refusals || 0) }
    : reviewerExecFailureSignal({
      cascadeState,
      currentRow,
      reviewerModel: baseRoute?.reviewerModel || null,
    });
  // A primary-account quota failure does not exhaust the corporate account.
  if (!baseRoute.codexAccountHold && codexQuotaFailureOnDifferentAccount({
    currentRow, reviewerModel: baseRoute.reviewerModel, signal: execFailureSignal,
    codexBrokerProvider: baseRoute.codexBrokerProvider,
  })) return { ...baseRoute };
  if (tokenHoldExhausted || sameHeadExecFailureMeetsThreshold({
    currentRow,
    headSha,
    reviewerModel: baseRoute?.reviewerModel,
    signal: execFailureSignal,
    threshold: execThreshold,
  })) {
    const attempted = [];
    for (const candidate of candidateReviewerModelsForExecFallback({ baseRoute, builderClass })) {
      const candidateModel = candidate.reviewerModel;
      const fallbackGrounding = reviewerModelGrounding(afhGrounding, candidateModel);
      attempted.push({
        reviewerModel: candidateModel,
        sameModelLastResort: candidate.sameModelLastResort,
        grounded: fallbackGrounding.grounded,
        provider: fallbackGrounding.provider,
        state: fallbackGrounding.state,
      });
      if (fallbackGrounding.grounded || fallbackGrounding.accountHold) continue;
      const fallbackRoute = reviewerRouteForModel(candidateModel);
      return {
        ...baseRoute,
        reviewerModel: fallbackRoute.reviewerModel,
        codexBrokerProvider: fallbackRoute.reviewerModel === 'codex' ? fallbackGrounding.brokerProvider || 'codex' : null,
        quotaBlocked: false,
        botTokenEnv: fallbackRoute.botTokenEnv,
        reviewerModelFallback: {
          event: 'reviewer-model-fallback',
          reason: tokenHoldExhausted ? 'token-refresh-hold-exhausted' : 'repeated-reviewer-exec-failure',
          ...(tokenHoldExhausted ? { tokenRefreshHold: tokenHold } : {}),
          fromReviewerModel: baseRoute.reviewerModel,
          toReviewerModel: fallbackRoute.reviewerModel,
          failureClass: execFailureSignal.failureClass,
          failureCount: execFailureSignal.failureCount,
          threshold: execThreshold,
          headSha,
          builderClass,
          sameModelAsBuilder: isCrossModelReviewWaived(builderClass, fallbackRoute.reviewerModel),
          lastResort: candidate.sameModelLastResort,
        },
      };
    }
    return {
      ...baseRoute,
      reviewerModelFallbackSkipped: {
        event: 'reviewer-model-fallback-skipped',
        reason: attempted.length > 0 ? 'no-healthy-alternative' : 'no-eligible-alternative',
        fromReviewerModel: baseRoute.reviewerModel,
        failureClass: execFailureSignal.failureClass,
        failureCount: execFailureSignal.failureCount,
        threshold: execThreshold,
        headSha,
        builderClass,
        attempted,
      },
    };
  }

  const threshold = resolveReviewerTimeoutFallbackThreshold(env);
  if (threshold <= 0) return { ...baseRoute };
  const timeoutFailures = Number(cascadeState?.transientFailureBreakdown?.['reviewer-timeout'] || 0);
  if (cascadeState?.lastFailureClass !== 'reviewer-timeout' || timeoutFailures < threshold) {
    return { ...baseRoute };
  }
  const fallbackModel = resolveReviewerTimeoutFallbackModel(env);
  if (!fallbackModel || fallbackModel === baseRoute?.reviewerModel) return { ...baseRoute };
  if (reviewerRefusesBuilder(builderClass, fallbackModel)) return { ...baseRoute };
  if ((baseRoute?.excludedReviewerModels || []).some((model) => normalizeReviewerAttribution(model) === normalizeReviewerAttribution(fallbackModel))) return { ...baseRoute };
  const fallbackRoute = reviewerRouteForModel(fallbackModel);
  if (!fallbackRoute) return { ...baseRoute };
  // AFH-04: never switch the timeout fallback onto a reviewer whose provider is
  // authoritatively grounded (hard or AFH-02 soft) — that trades a slow reviewer
  // for one that cannot spawn at all. No signal → unchanged behavior.
  const fallbackGrounding = reviewerModelGrounding(afhGrounding, fallbackModel);
  if (fallbackGrounding.grounded || fallbackGrounding.accountHold) {
    return {
      ...baseRoute,
      afhTimeoutFallbackSkipped: {
        candidateReviewerModel: fallbackModel,
        provider: fallbackGrounding.provider,
        state: fallbackGrounding.state,
        hardGrounded: fallbackGrounding.hardGrounded,
        softGrounded: fallbackGrounding.softGrounded,
      },
    };
  }
  return {
    ...baseRoute,
    reviewerModel: fallbackRoute.reviewerModel,
    codexBrokerProvider: fallbackRoute.reviewerModel === 'codex' ? fallbackGrounding.brokerProvider || 'codex' : null,
    quotaBlocked: false,
    botTokenEnv: fallbackRoute.botTokenEnv,
    timeoutFallback: {
      fromReviewerModel: baseRoute.reviewerModel,
      toReviewerModel: fallbackRoute.reviewerModel,
      timeoutFailures,
      threshold,
      builderClass,
      sameModelAsBuilder: isCrossModelReviewWaived(builderClass, fallbackRoute.reviewerModel),
    },
  };
}

export function resolveStaleReviewerReconcilePerPoll(env = process.env) {
  const raw = env.ADVERSARIAL_STALE_REVIEWER_RECONCILE_PER_POLL;
  if (raw === undefined || raw === null || raw === '') return DEFAULT_STALE_REVIEWER_RECONCILE_PER_POLL;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) return DEFAULT_STALE_REVIEWER_RECONCILE_PER_POLL;
  return parsed;
}

// Internal helpers exposed for tests only (repo convention, see
// src/hq-worker-classes.mjs). Not part of the module's public contract.
export const __testing = {
  reviewerExecFailureCount,
  reviewerExecFailureSignal,
};
