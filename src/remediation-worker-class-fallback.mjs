import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';
import { resolvePooledWorkerRouting } from './worker-token-pool.mjs';
import { FLEET_QUOTA_STATUS_TIMEOUT_MS } from './fleet-quota-status.mjs';
import { corporateClaudeLane, selectClaudeAccountLaneFromSnapshot } from './claude-account-routing.mjs';
import { codexWorkerLaneFromSnapshot, isAutomaticCodexAccountPolicy } from './codex-account-routing.mjs';
// LANEFAILOVER-01: automatic Codex claims use the configured account order
// and hold on unknown evidence. Pins/non-Codex retain the cross-model fallback
// contract below, including its job-local evidence and infrastructure repair.
// Cap-aware remediation worker-class fallback (the remediation-dispatch analogue
// of the AMA closer HHR harness-fallback in ./ama/harness-fallback.mjs).
//
// SEV (2026-08-19): the remediation-worker class is routed by builder-tag writer
// diversity (`pickRemediationWorkerClass`): a [claude-code] PR routes to `codex`
// to remediate. When codex's OpenAI-OAuth quota is EXHAUSTED, that routed codex
// worker cannot spawn — it quota-holds and the PR sits un-remediated (observed on
// #5542 while codex was capped until 2026-08-20). The merge/hammer path already
// auto-falls-back (`roles.adversarial.merge_authority.worker_class_fallback`), but
// the remediation path did not, so an operator had to hand-pin
// `ADVERSARIAL_REVIEW_DEFAULT_REMEDIATOR=claude-code` and un-pin it on recovery.
//
// This module removes the hard-pin churn: when the routed primary harness is
// CAPPED, fall back to the first declared fallback class that is not. It
// AUTO-REVERTS: the check runs on every claim, so the routed primary is used
// again the moment its provider recovers.
//
// REMFALLBACK-01 (SEV3 agent-os#7327, 2026-09-29): AR#859 only recognized a hard
// provider-level ground, so a gpt-6-sol weekly cap — reported as openai
// `unknown` with `model_only_exhaustion` — kept every codex-routed remediation
// respawning codex hourly until the retry budget parked it. "Capped" now means
// any of, and never a guess:
//   - the provider is hard-grounded (exhausted / suspended / grounded);
//   - the routed MODEL is exhausted (its `models[]` row, or the provider's
//     `model_only_exhaustion` signature);
//   - AFH-02 soft-grounds the provider;
//   - the job's own quota hold recorded a provider reset later than one hold
//     window from now (job-local, so it survives an unreadable fleet status).
// Degraded / unknown states alone still do not cap, and an unreadable status
// with no job-local evidence keeps the primary (fail-open, matching HHR).
//
// Cross-model review stays intact: a fallback remediator writes the commits the
// PR's next round reviews, so a candidate whose model family could review that
// round is skipped, by the same `isCrossModelReviewWaived` rule reviewer
// selection uses to keep a builder from reviewing its own work. The routed
// primary itself (builder-tag route or operator pin) is not second-guessed.
import { statSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { promisify } from 'node:util';
import { execFile as execFileCb } from 'node:child_process';

import {
  harnessCapFromStatuses,
  parseHqFleetQuotaSnapshot,
  quotaStatusesFromSnapshot,
  providerForQuotaHarness,
} from './fleet-quota-status.mjs';
import { loadRoleConfig, resolveRemediatorFallback, codexWorkerAccountPolicy } from './role-config.mjs';
import { markRemediationConfigError } from './remediation-dispatch-mode.mjs';
import { MAX_QUOTA_HOLD_WINDOW_MS, remediatorQuotaEvidence } from './remediation-quota-evidence.mjs';
import {
  resolveClaudeRemediationModel,
  resolveCodexRemediationModel,
  resolveGeminiRemediationModel,
  resolveRemediationModel,
  ensureWorkerRegistryReady,
} from './adapters/agent-runtime/local/remediation.mjs';
import { resolveConfiguredNonBlockingCodexModel } from './adapters/agent-runtime/local/non-blocking-codex-model.mjs';
import {
  isCrossModelReviewWaived,
  normalizeReviewerModel,
  normalizeBuilderClass,
  routeSubject,
} from './adapters/subject/github-pr/routing.mjs';

import {
  GEMINI_REMEDIATED_HEAD_REASON,
  alternateReviewerForGeminiRemediation,
} from './gemini-remediated-head.mjs';
import { normalizeRemediationWorkerClass } from './remediation-worker-class.mjs';
export { normalizeRemediationWorkerClass } from './remediation-worker-class.mjs';

// REMEDIATORLANE-01 / REMLANEACCOUNT-01: the one capability check between lane
// selection and the orchestration mode that must run it. The corporate Claude
// lane is account-bound, and only HQ dispatch ('os') binds a run to that
// account. Native mode ('local') does not refuse it: the consume path hands the
// lane to HQ dispatch (remediationLaneRuntimeMode) whenever HQ dispatch can be
// reached from this host, because a refusal strands every comment-only PR while
// the other lanes are capped. The lane is refused only when it genuinely cannot
// be bound: no HQ_ROOT, or one that does not exist. An unknown mode refuses
// nothing, which keeps direct callers' behaviour unchanged.
const ACCOUNT_BOUND_REMEDIATION_WORKER_CLASSES = new Set(['remediator-claude-corp', 'remediator-grok']);

// The same fallbacks the AMA closer applies to its HQ dispatch (follow-up-merge-agent).
const NATIVE_HANDOFF_PARENT_SESSION = 'session:adversarial-review:watcher';
const NATIVE_HANDOFF_PROJECT = 'pr-merge-orchestration';

export function isAccountBoundRemediationWorkerClass(workerClass) {
  return ACCOUNT_BOUND_REMEDIATION_WORKER_CLASSES.has(workerClass);
}

function hqDispatchReachable(env) {
  const root = String(env?.HQ_ROOT || '').trim();
  if (!root) return false;
  try {
    return statSync(resolvePath(root)).isDirectory();
  } catch {
    return false;
  }
}

// The handoff dispatches with the same HQ session/project fallbacks the closer uses.
export function applyHqDispatchHandoffEnv(env, { workerClass, runtimeMode, log = console } = {}) {
  env.HQ_PARENT_SESSION ||= NATIVE_HANDOFF_PARENT_SESSION;
  env.HQ_PROJECT ||= NATIVE_HANDOFF_PROJECT;
  log.info?.(`[follow-up-remediation] remediation lane ${workerClass} handed to HQ dispatch in ${runtimeMode} mode `
    + '(account-bound lane; HQ dispatch binds the account)');
}

export function remediationLaneModeRefusal(workerClass, mode, { env = process.env } = {}) {
  return mode && mode !== 'os' && ACCOUNT_BOUND_REMEDIATION_WORKER_CLASSES.has(workerClass)
    && !hqDispatchReachable(env)
    ? 'requires-account-bound-hq-dispatch' : null;
}

// The mode that actually runs `workerClass`: native mode ('local') hands an
// account-bound lane to HQ dispatch ('os'), the path that binds the account.
// Claim, liveness, completion and reaping all follow the persisted 'hq'
// dispatch path from there, exactly as for any HQ-dispatched remediator.
export function remediationLaneRuntimeMode(workerClass, mode, { env = process.env } = {}) {
  return mode === 'local' && ACCOUNT_BOUND_REMEDIATION_WORKER_CLASSES.has(workerClass)
    && !remediationLaneModeRefusal(workerClass, mode, { env })
    ? 'os' : mode;
}

const execFileAsync = promisify(execFileCb);

// The fallback chain is declared config (REMFALLBACK-01):
// `roles.remediator_fallback`, schema-registered in the Node, Python and shell
// loaders, with the default in the schema rather than in code. Candidate
// availability is checked against fleet quota before selection, so a grounded
// Claude route can recover on Codex and the normal cross-model route returns
// when Claude recovers. The AR#859 env toggle
// `ADVERSARIAL_REVIEW_REMEDIATOR_WORKER_CLASS_FALLBACK` is an alias of the key;
// `[]` (or an empty env value) disables the fallback.
export function remediationWorkerClassFallback(env = process.env, { topPath, loaderImpl } = {}) {
  return resolveRemediatorFallback({ env, topPath, loaderImpl });
}

function resolveHqPath(env = process.env) {
  return String(env?.AGENT_OS_HQ_BIN || env?.HQ_BIN || 'hq').trim() || 'hq';
}

// Cap state of one remediator class at claim time. Fleet evidence that the
// class is capped wins. Otherwise the job's own quota evidence applies unless a
// good probe landed after that hold was recorded (the cap cleared early). A
// reset inside one hold window does not reroute: the class keeps the job and
// holds until the reset ("a short hold keeps codex").
function classCapState(workerClass, { evidence, statuses, model, authPath }) {
  const fleet = statuses ? harnessCapFromStatuses(statuses, { harness: workerClass, model, authPath }) : null;
  if (fleet?.capped) {
    return { capped: true, capSource: fleet.capSource, state: fleet.state, model: fleet.model, resetAt: fleet.resetAt, available: false };
  }
  const evidenceClass = workerClass === 'remediator-claude' ? 'claude-code' : workerClass;
  const local = evidence.get(evidenceClass) || null;
  const clearedByFleet = Boolean(local && fleet?.available)
    && Date.parse(String(fleet.lastGoodAt || '')) > Date.parse(String(local.requeuedAt || ''));
  const state = fleet ? fleet.state : 'unverified';
  if (local && !clearedByFleet) {
    return local.pastHoldWindow
      ? { capped: true, capSource: 'provider-reset-past-hold-window', state, model, resetAt: local.resetAt, available: false }
      : { capped: false, resetsWithinHoldWindow: true, state, model, resetAt: local.resetAt, available: false };
  }
  return { capped: false, state, model, resetAt: null, available: fleet ? fleet.available : null };
}

function hasQuotaHold(cap) {
  return cap.capped || cap.resetsWithinHoldWindow === true;
}

// A capped class with nothing to take its place is held, never respawned: until
// its reset when that is known and inside one hold window, else for one window.
function holdUntilFor(cap, nowMs) {
  const ceilingMs = nowMs + MAX_QUOTA_HOLD_WINDOW_MS;
  const resetMs = Date.parse(String(cap?.resetAt || ''));
  return new Date(Number.isFinite(resetMs) && resetMs > nowMs ? Math.min(resetMs, ceilingMs) : ceilingMs).toISOString();
}

// REMGEMINI-01: a class whose governed model or registry entry cannot be
// resolved cannot run this launch. Its typed fault is recorded so the selection
// skips that one candidate and tries the next; it never aborts the selection.
function modelOf(modelForClass, workerClass, unresolved = null) {
  if (typeof modelForClass !== 'function') return null;
  try {
    return modelForClass(workerClass) || null;
  } catch (error) {
    if (error.code === 'registry-unavailable') unresolved?.set(workerClass, error);
    return null;
  }
}

function modelUnresolvedSkip(workerClass, error) {
  return { workerClass, reason: 'model-unresolvable', detail: String(error?.message || error) };
}

// GEMINIREMEDIATE-01: Gemini is the always-on reviewer, so refusing it whenever
// Gemini reviews the next round meant it could never remediate. It may remediate
// when the next round can go to another reviewer model; the watcher then
// excludes Gemini from that PR's reviews (gemini-remediated-head). With no
// alternate (or no builder to judge it by) today's refusal stands, and says why.
// The alternate is the reviewer the watcher will route that head to: the
// builder's domain route with Gemini excluded (gemini-remediated-head). A route
// that cannot be resolved leaves no alternate, so the refusal stands.
function geminiExcludedReviewerModel(job, builderClass, { env, topPath, loaderImpl }) {
  try {
    const route = routeSubject({ builderClass, domainId: job?.domainId || 'code-pr' },
      { env, topPath, loaderImpl, geminiReviewerMode: 'off', excludedReviewerModels: ['gemini'] });
    return route?.configBroken ? null : (route?.reviewerModel ?? null);
  } catch {
    return null;
  }
}

function geminiNextRoundDecision({ job, capOf, routeConfig }) {
  const builderClass = String(job?.builderTag || '').trim().toLowerCase();
  if (!builderClass) return { refusal: 'reviews-next-round:gemini' };
  const alternate = alternateReviewerForGeminiRemediation({ builderClass, capOf,
    reviewerModel: geminiExcludedReviewerModel(job, builderClass, routeConfig) });
  if (!alternate.available) return {
    refusal: `reviews-next-round:gemini;${alternate.reason}`,
    blockedQuota: alternate.blockedQuota,
  };
  return { reviewerReassignment: {
    from: 'gemini', to: alternate.reviewerModel, reason: GEMINI_REMEDIATED_HEAD_REASON,
    builderClass, considered: alternate.considered,
  } };
}

async function readFleetQuotaStatuses({ env, hqPath, execFileImpl }) {
  if (typeof execFileImpl !== 'function') return { statuses: null, error: 'fleet-quota-status-not-wired' };
  try {
    const result = await execFileImpl(hqPath, ['fleet', 'quota', 'status', '--json'], {
      env,
      encoding: 'utf8',
      maxBuffer: 5 * 1024 * 1024,
      timeout: loadAwareTimeoutMs(FLEET_QUOTA_STATUS_TIMEOUT_MS),
    });
    const stdout = typeof result === 'string' ? result : String(result?.stdout || '');
    const snapshot = parseHqFleetQuotaSnapshot(stdout);
    return { statuses: quotaStatusesFromSnapshot(snapshot), snapshot, error: null };
  } catch (err) {
    // Fail-open: a status we cannot read is not authoritative grounding.
    return { statuses: null, error: String(err?.message || err) };
  }
}

// Preserve original builder provenance before pool selection and after handoff.
export function remediationSubjectRefusal(job, workerClass, { env = process.env, topPath, loaderImpl } = {}) {
  if (normalizeReviewerModel(workerClass) === 'grok') {
    if (normalizeBuilderClass(job?.builderTag) === 'grok') return 'grok-acting-lane-unavailable';
    if (!normalizeBuilderClass(job?.builderTag)) return 'unknown-builder-family';
    if (workerClass !== 'remediator-grok') return 'grok-acting-lane-unavailable';
    try {
      const cfg = loadRoleConfig({ env, topPath, loaderImpl, contextKey: 'roles.remediator' });
      if (cfg.get('grok.enabled', false) !== true || cfg.get('grok.remediator.enabled', false) !== true) {
        return 'grok-remediator-disabled';
      }
    } catch (error) {
      // Unreadable config is retryable; only settled flags refuse the subject.
      throw markRemediationConfigError(error, { configKey: 'roles.remediator' });
    }
  }
  if (job && (!job.domainId || job.domainId === 'code-pr')
    && !normalizeBuilderClass(job.builderTag)) return 'unknown-builder-family';
  if (job?.builderTagRecovery && isCrossModelReviewWaived(job.builderTag, workerClass)) {
    return 'builder-cannot-remediate-own-pr';
  }
  return null;
}

/**
 * @param {Object} args
 * @param {string} args.primary — the routed remediation worker_class (from pickRemediationWorkerClass).
 * @param {string[]=} args.fallbackWorkerClasses — ordered fallback classes (roles.remediator_fallback).
 * @param {Object=} args.job — the claimed job; its quota holds are job-local cap evidence.
 * @param {number=} args.nowMs
 * @param {Function=} args.modelForClass — class → the model it would run, for model-level caps.
 * @param {string[]=} args.reviewerModels — models that may review the PR's next round
 *   (nextRoundReviewerModels); a fallback of one of their families is skipped.
 * @param {Object=} args.env
 * @param {'personal-first'|'corporate-first'|'pinned'=} args.codexAccountPolicy — dispatch wrappers preserve operator pins.
 * @param {string=} args.hqPath
 * @param {string=} args.topPath — config cascade for the reviewer route a Gemini remediation hands the next round to.
 * @param {Function=} args.loaderImpl
 * @param {Function|null=} args.execFileImpl — DI for `hq fleet quota status --json`;
 *   null skips the fleet read so only job-local evidence applies.
 * @param {'os'|'local'|null=} args.remediationMode — the orchestration mode that will run
 *   the selection; a lane it refuses (remediationLaneModeRefusal) is never returned.
 * @returns {Promise<{ workerClass: string, fellBack: boolean, hold: boolean, reason: string,
 *   from?: string, to?: string, capSource?: string, primaryState?: string, resetAt?: string,
 *   holdUntil?: string, timedRetry?: boolean, candidateState?: string,
 *   skipped?: Array<{ workerClass: string, reason: string, detail?: string }>, error?: string,
 *   modeRefusals?: Array<{ workerClass: string, mode: string, reason: string }> }>}
 */
export async function resolveRemediationWorkerClassWithFallback({ remediationMode = null, ...args } = {}) {
  const modeRefusals = [];
  const routing = await resolveModeRunnableWorkerClass({ ...args, remediationMode, modeRefusals });
  return modeRefusals.length ? { ...routing, modeRefusals } : routing;
}

async function resolveModeRunnableWorkerClass({
  remediationMode,
  modeRefusals,
  primary,
  fallbackWorkerClasses,
  job = null,
  nowMs = Date.now(),
  modelForClass = null,
  ensureWorkerRegistryReadyImpl = ensureWorkerRegistryReady,
  reviewerModels = [],
  env = process.env,
  hqPath = resolveHqPath(env),
  execFileImpl = execFileAsync,
  codexAccountPolicy = 'corporate-first',
  selectAccountImpl,
  topPath,
  loaderImpl,
} = {}) {
  // A subject-refused primary walks the fallback chain without being re-picked
  // by pool or account routing.
  const refusal = remediationSubjectRefusal(job, primary, { env, topPath, loaderImpl });
  const subjectSkips = (Array.isArray(fallbackWorkerClasses) ? fallbackWorkerClasses : []).map(workerClass =>
    ({ workerClass, reason: remediationSubjectRefusal(job, workerClass, { env, topPath, loaderImpl }) }));
  const fallbacks = [...new Set(subjectSkips.filter(({ reason }) => !reason).map(({ workerClass: value }) =>
    normalizeRemediationWorkerClass(value) || String(value || '').trim().toLowerCase())
    .filter(Boolean))];
  const refusedSkips = refusal ? subjectSkips.filter(({ reason }) => reason) : [];
  if (refusal && !fallbacks.length) return { workerClass: primary, hold: true, fellBack: false, reason: refusal,
    ...(refusedSkips.length ? { skipped: refusedSkips } : {}) };
  await ensureWorkerRegistryReadyImpl({env});
  const routeConfig = { env, topPath, loaderImpl };
  modelForClass ??= (workerClass) => remediatorModelForClass(workerClass, { job, env });
  let primaryClass = normalizeRemediationWorkerClass(primary) || String(primary || '').trim().toLowerCase();
  const base = { workerClass: primaryClass, fellBack: false, hold: false };
  const lastInfrastructureRetry = job?.remediationPlan?.retryHistory?.findLast(entry =>
    entry.round === job.remediationPlan.currentRound && entry.retryMetadata?.code === 'infrastructure-refund');
  const preferCrossFamily = Boolean(lastInfrastructureRetry?.retryMetadata?.harnessSpecific
    && (lastInfrastructureRetry.retryMetadata.workerClass === primaryClass
      || (lastInfrastructureRetry.retryMetadata.reason === 'codex-tool-host-unavailable'
        && ['codex', 'remediator-codex'].includes(primaryClass))));
  const pooled = refusal ? null : await resolvePooledWorkerRouting({ primary: primaryClass, fallbackWorkerClasses: fallbacks,
    kind: 'remediator', env, modelForClass, reviewerModels, selectAccountImpl, preferCrossFamily,
    infrastructureReason: lastInfrastructureRetry?.retryMetadata?.reason,
    resolveUnpooledFallback: async candidate => {
      if (candidate !== 'gemini') return null;
      const ownReviewer = reviewerModels.find(model => isCrossModelReviewWaived(candidate, model));
      let reviewerReassignment = null;
      if (ownReviewer) {
        const { statuses } = await readFleetQuotaStatuses({ env, hqPath, execFileImpl });
        const evidence = remediatorQuotaEvidence(job, { nowMs });
        const decision = geminiNextRoundDecision({ job, routeConfig,
          capOf: (harness) => classCapState(harness, { evidence, statuses, model: null }) });
        if (decision.refusal) return { hold: true, reason: decision.refusal };
        ({ reviewerReassignment } = decision);
      }
      try {
        const routing = await resolveModeRunnableWorkerClass({
          primary: candidate, fallbackWorkerClasses: [], job, nowMs, modelForClass,
          ensureWorkerRegistryReadyImpl, reviewerModels, env, hqPath, execFileImpl,
          remediationMode, modeRefusals, codexAccountPolicy: 'pinned',
          selectAccountImpl: async () => null,
        });
        // A fallback needs positive availability when fleet evidence is readable.
        return !routing.hold && ['primary-available', 'fleet-quota-status-unavailable'].includes(routing.reason)
          ? { ...routing, ...(reviewerReassignment ? { reviewerReassignment } : {}) } : { ...routing, hold: true };
      } catch (error) {
        if (error.code !== 'registry-unavailable') throw error;
        return { hold: true, ...modelUnresolvedSkip(candidate, error) };
      }
    } });
  if (pooled) return { ...pooled, ...(pooled.hold ? { holdUntil: holdUntilFor(null, nowMs) } : {}) };

  if (!primaryClass) return { ...base, reason: 'no-fallback-configured' };
  if (!refusal && !providerForQuotaHarness(primaryClass)) {
    // The routed harness has no tracked provider — we cannot authoritatively
    // ground it, so never fall back (mirrors HHR 'primary-provider-untracked').
    return { ...base, reason: 'primary-provider-untracked' };
  }

  const evidence = remediatorQuotaEvidence(job, { nowMs });
  const { statuses, snapshot, error } = await readFleetQuotaStatuses({ env, hqPath, execFileImpl });
  await ensureWorkerRegistryReadyImpl({env});
  const unresolvedModels = new Map();
  const modelFor = (workerClass) => modelOf(modelForClass, workerClass, unresolvedModels);
  const unresolvedModel = (workerClass) => {
    modelFor(workerClass);
    return unresolvedModels.get(workerClass) || null;
  };
  // Model lookups only matter against fleet `models[]` rows.
  const capOf = (workerClass, authPath) => classCapState(workerClass, {
    evidence,
    statuses,
    model: statuses ? modelFor(workerClass) : null,
    authPath,
  });

  const automaticCodex = !refusal && isAutomaticCodexAccountPolicy(codexAccountPolicy)
    && ['codex', 'remediator-codex'].includes(primaryClass);
  const personalCap = automaticCodex ? capOf('codex') : null;
  const corporateCap = automaticCodex ? capOf('remediator-codex-corp') : null;
  const codexAccount = automaticCodex
    ? codexWorkerLaneFromSnapshot(snapshot, {
      workerClass: primaryClass, policy: codexAccountPolicy,
      ...(statuses ? { statuses } : {}), model: modelFor(primaryClass),
      // Only job-local exhaustion supplements the shared selector. Re-projecting
      // fleet caps here would turn stale quota into fresh exhaustion evidence.
      personalExhausted: personalCap.capSource === 'provider-reset-past-hold-window'
        || personalCap.resetsWithinHoldWindow === true,
      corporateExhausted: corporateCap.capSource === 'provider-reset-past-hold-window'
        || corporateCap.resetsWithinHoldWindow === true,
    }) : null;
  if (codexAccount?.hold || (codexAccount && codexAccount.workerClass !== primaryClass)) {
    return { ...base, ...codexAccount,
      fellBack: codexAccount.workerClass !== primaryClass, from: primaryClass, to: codexAccount.workerClass,
      ...(codexAccount.hold ? { holdUntil: holdUntilFor(null, nowMs) } : {}),
    };
  }
  if (codexAccount) Object.assign(base, codexAccount);

  // REMEDIATORLANE-01: each lane the mode refuses is recorded once, with why.
  const refuseInMode = (workerClass) => {
    const reason = remediationLaneModeRefusal(workerClass, remediationMode, { env });
    if (reason && !modeRefusals.some((entry) => entry.workerClass === workerClass)) {
      modeRefusals.push({ workerClass, mode: remediationMode, reason });
    }
    return reason;
  };
  const accountLane = (name) => {
    if (!snapshot) return null;
    const workerClass = ['claude', 'claude-code'].includes(name) ? 'remediator-claude' : name;
    const corporate = corporateClaudeLane(workerClass);
    if (!corporate) return null;
    const model = modelFor(name);
    const blocked = ['remediator-claude', 'remediator-claude-corp'].filter(name => capOf(name).capped);
    const select = (blockedWorkerClasses) => selectClaudeAccountLaneFromSnapshot(snapshot, {
      statuses, blockedWorkerClasses, workerClass, model,
    });
    let lane = select(blocked);
    // Selecting a lane the mode refuses, or holding on its unknown evidence,
    // strands the job. Re-select without it: the existing account order then
    // falls through to the next Claude account, or holds when none is ready.
    if (lane && ((lane.workerClass === corporate && !lane.hold)
      || (lane.reason === 'claude-account-evidence-unknown' && !blocked.includes(corporate))) && refuseInMode(corporate)) {
      lane = select([...blocked, corporate]);
    }
    if (refusal && lane?.hold) {
      // Account readiness also depends on the broker and reserve floor. Use
      // each eligible lane's quota reset only to time the next full selection.
      const retryCaps = [
        [corporate, 'oauth-corp'],
        [corporate.replace(/-corp$/, ''), 'oauth'],
      ].filter(([laneClass]) => !remediationLaneModeRefusal(laneClass, remediationMode, { env })
        && !unresolvedModel(laneClass))
        .map(([laneClass, authPath]) => capOf(laneClass, authPath))
        .filter(hasQuotaHold);
      return { ...lane, retryCaps };
    }
    return lane;
  };
  const primaryAccount = refusal ? null : accountLane(primaryClass);
  if (primaryAccount?.reason === 'claude-account-evidence-unknown'
    || (!refusal && !snapshot && primaryClass === 'remediator-claude-corp' && !refuseInMode(primaryClass))) {
    return { ...base, hold: true, holdUntil: holdUntilFor(null, nowMs),
      reason: primaryAccount?.reason || 'fleet-quota-status-unavailable' };
  }
  if (primaryAccount && !primaryAccount.hold) {
    primaryClass = primaryAccount.workerClass;
    Object.assign(base, { workerClass: primaryClass, fellBack: primaryClass !== primary,
      from: primary, to: primaryClass });
  }
  // A routed or pinned primary the mode refuses, or whose model cannot be
  // resolved, is treated like a capped one: the declared fallbacks are tried,
  // and the job holds (or defers on the model fault) if none can run.
  const primaryModeRefused = !refusal && refuseInMode(primaryClass);
  const primaryUnresolved = refusal || primaryModeRefused ? null : unresolvedModel(primaryClass);
  const primaryCap = refusal
    ? { capped: true, available: false, capSource: refusal, resetAt: null }
    : primaryModeRefused
      ? { ...capOf(primaryClass), capped: true, available: false, capSource: 'remediation-lane-unrunnable-in-mode' }
      : primaryUnresolved
        ? { ...capOf(primaryClass), capped: true, available: false, capSource: 'model-unresolvable' }
        : primaryAccount?.hold
          ? { ...capOf(primaryClass), capped: true, available: false, capSource: primaryAccount.reason }
          : capOf(primaryClass);
  const infrastructureFallback = !refusal && lastInfrastructureRetry?.retryMetadata?.harnessSpecific
    && (lastInfrastructureRetry.retryMetadata.workerClass === primaryClass
      || (lastInfrastructureRetry.retryMetadata.reason === 'codex-tool-host-unavailable'
        && ['codex', 'remediator-codex-corp'].includes(primaryClass)));
  if (!primaryCap.capped && (!infrastructureFallback || primaryCap.resetsWithinHoldWindow)) {
    if (primaryCap.resetsWithinHoldWindow) {
      return {
        ...base,
        hold: true,
        holdUntil: holdUntilFor(primaryCap, nowMs),
        reason: 'primary-resets-within-hold-window',
        capSource: 'provider-reset-within-hold-window',
        primaryState: primaryCap.state,
        model: primaryCap.model || null,
        resetAt: primaryCap.resetAt,
      };
    }
    const reason = statuses === null
      ? 'fleet-quota-status-unavailable'
      : primaryCap.available ? 'primary-available' : 'primary-not-grounded';
    return {
      ...base,
      reason: base.reason || reason,
      primaryState: primaryCap.state,
      ...(statuses === null && error ? { error } : {}),
    };
  }

  // REMGEMINI-01: every launch walks the configured order from the top. A
  // candidate that cannot run now is skipped for this launch only; the order
  // itself is never rewritten, so a recovered candidate wins the next launch.
  const skipped = [...refusedSkips];
  let retry = null;
  const deferFallback = (skip, { caps = [null], timedRetry = true } = {}) => {
    skipped.push(skip);
    if (!refusal) return;
    for (const cap of caps) {
      const holdUntil = holdUntilFor(cap, nowMs);
      if (!retry || holdUntil < retry.holdUntil) {
        retry = { workerClass: skip.workerClass, holdUntil, timedRetry,
          model: timedRetry ? null : cap?.model || null, resetAt: cap?.resetAt || null };
      }
    }
  };
  for (let candidate of fallbacks) {
    if (candidate === primaryClass) continue;
    // Account lane selection stays within the candidate's reviewer family.
    // The corporate Codex twin continues the routed writer's diversity decision.
    const ownReviewer = (Array.isArray(reviewerModels) ? reviewerModels : [])
      .find((reviewerModel) => isCrossModelReviewWaived(candidate, reviewerModel));
    const corporateContinuation = candidate === 'remediator-codex-corp'
      && ['codex', 'remediator-codex'].includes(primaryClass);
    let reviewerReassignment = null;
    if (ownReviewer && !corporateContinuation) {
      const decision = candidate === 'gemini' && ownReviewer === 'gemini'
        ? geminiNextRoundDecision({ job, routeConfig,
          capOf: (harness) => classCapState(harness, { evidence, statuses, model: null }) })
        : { refusal: `reviews-next-round:${ownReviewer}` };
      if (decision.refusal) {
        const skip = { workerClass: candidate, reason: decision.refusal };
        if (decision.blockedQuota) deferFallback(skip, { caps: decision.blockedQuota });
        else skipped.push(skip);
        continue;
      }
      ({ reviewerReassignment } = decision);
    }
    if (!providerForQuotaHarness(candidate)) {
      skipped.push({ workerClass: candidate, reason: 'provider-untracked' });
      continue;
    }
    // Refuse the declared identity before account-family routing can turn an
    // unrunnable corporate fallback into an undeclared personal account.
    if (refuseInMode(candidate)) {
      deferFallback({ workerClass: candidate, reason: `unrunnable-in-mode:${remediationMode}` });
      continue;
    }
    const declaredModelError = unresolvedModel(candidate);
    if (declaredModelError) {
      deferFallback(modelUnresolvedSkip(candidate, declaredModelError));
      continue;
    }
    const account = accountLane(candidate);
    if (account?.hold) {
      deferFallback({ workerClass: candidate, reason: account.reason },
        account.retryCaps?.length ? { caps: account.retryCaps } : undefined);
      continue;
    }
    // A replacement account lane needs its own mode and model checks.
    if (account && account.workerClass !== candidate) {
      candidate = account.workerClass;
      if (refuseInMode(candidate)) {
        deferFallback({ workerClass: candidate, reason: `unrunnable-in-mode:${remediationMode}` });
        continue;
      }
      const accountModelError = unresolvedModel(candidate);
      if (accountModelError) {
        deferFallback(modelUnresolvedSkip(candidate, accountModelError));
        continue;
      }
    }
    const cap = capOf(candidate);
    // A readable snapshot must confirm availability. The corporate Codex
    // lane needs positive evidence even when the snapshot is unreadable.
    const needsAvailability = statuses !== null || candidate === 'remediator-codex-corp';
    const quotaRefusal = cap.capped
      ? `capped:${cap.capSource}`
      : cap.resetsWithinHoldWindow
        ? 'resets-within-hold-window'
        : needsAvailability && !cap.available ? `unavailable:${cap.state}` : null;
    if (quotaRefusal) {
      deferFallback({ workerClass: candidate, reason: quotaRefusal }, { caps: [cap], timedRetry: !hasQuotaHold(cap) });
      continue;
    }
    return {
      workerClass: candidate,
      fellBack: true,
      hold: false,
      from: primaryClass,
      to: candidate,
      reason: infrastructureFallback ? 'infrastructure-fallback' : 'primary-grounded-fallback',
      capSource: infrastructureFallback ? lastInfrastructureRetry.retryMetadata.reason : primaryCap.capSource,
      primaryState: primaryCap.state,
      resetAt: primaryCap.resetAt,
      candidateState: statuses ? cap.state : 'unverified',
      skipped,
      ...(reviewerReassignment ? { reviewerReassignment } : {}),
    };
  }

  if (refusal) {
    // Keep the refused primary out of retry timing and quota revalidation.
    return retry
      ? { ...base, ...retry, hold: true, skipped,
        reason: modeRefusals.length ? 'remediation-lane-unrunnable-in-mode' : 'no-available-fallback' }
      : { ...base, hold: true, reason: refusal, capSource: refusal, skipped };
  }

  // Infrastructure fallback is a preference. An uncapped primary may have
  // recovered; never create a quota hold solely because its harness failed.
  if (infrastructureFallback && !primaryCap.capped && !primaryCap.resetsWithinHoldWindow) {
    return { ...base, reason: 'infrastructure-fallback-unavailable', primaryState: primaryCap.state, skipped };
  }

  // An unresolvable primary with nothing to take its place keeps the typed
  // model deferral the consume path already requeues on.
  if (primaryUnresolved) throw primaryUnresolved;

  // Nothing can take the job. Respawning the capped primary is a guaranteed
  // failure, so the caller holds it instead and re-resolves on the next claim.
  // A lane refused by the mode names that as the reason (REMEDIATORLANE-01).
  return {
    ...base,
    hold: true,
    holdUntil: holdUntilFor(primaryCap, nowMs),
    reason: modeRefusals.length ? 'remediation-lane-unrunnable-in-mode'
      : fallbacks.some((candidate) => candidate !== primaryClass) ? 'no-available-fallback' : 'no-fallback-configured',
    capSource: primaryCap.capSource,
    primaryState: primaryCap.state,
    model: primaryCap.model || null,
    resetAt: primaryCap.resetAt,
    skipped,
  };
}

// REMFALLBACK-01 item 4: the models that may review this PR's next round. That
// is the reviewer of the round being remediated (which already reflects any
// reviewer fallback in force, e.g. gemini while codex is capped), plus the
// route reviewer selection gives the PR's builder, with and without its primary
// reviewer quota-capped (the gemini fallback layer).
export function nextRoundReviewerModels(job, { env = process.env, topPath, loaderImpl } = {}) {
  const models = new Set();
  const add = (value) => {
    const model = normalizeReviewerModel(value);
    if (model) models.add(model);
  };
  add(job?.reviewerModel);
  const builderClass = String(job?.builderTag || '').trim().toLowerCase();
  for (const primaryReviewerQuotaCapped of builderClass ? [false, true] : []) {
    try {
      add(routeSubject(
        { builderClass, domainId: job?.domainId || 'code-pr' },
        { env, topPath, loaderImpl, primaryReviewerQuotaCapped },
      )?.reviewerModel);
    } catch {
      // A broken reviewer route leaves the recorded reviewer as the constraint.
    }
  }
  return [...models];
}

// The model each remediator class would spawn with, for model-level caps.
function remediatorModelForClass(workerClass, { job, env }) {
  if (['codex', 'remediator-codex', 'remediator-codex-corp'].includes(workerClass)) {
    return job?.nonBlockingOnly === true
      ? resolveConfiguredNonBlockingCodexModel(env).resolvedModel
      : workerClass === 'remediator-codex'
        ? resolveRemediationModel(workerClass, { env, fallbackModel: null }).resolvedModel
        : resolveCodexRemediationModel(env);
  }
  if (workerClass === 'remediator-claude') return resolveRemediationModel(workerClass, { env, fallbackModel: null }).resolvedModel;
  if (['claude-code', 'remediator-claude-corp'].includes(workerClass)) return resolveClaudeRemediationModel(env).resolvedModel;
  if (workerClass === 'remediator-grok') return resolveRemediationModel(workerClass, { env, fallbackModel: null }).resolvedModel;
  if (workerClass === 'gemini') return resolveGeminiRemediationModel(env);
  return null;
}

// REMFALLBACK-01 item 2: the consume path's single call. It runs on EVERY claim,
// not only at job creation, so a held job moves to the fallback on its next
// claim. `resolveImpl` is the daemon's fleet-status-aware resolver; without one
// (unit tests, direct callers) only the job's own quota evidence applies.
export async function resolveClaimedRemediatorRouting({
  job,
  primary,
  env = process.env,
  nowMs = Date.now(),
  resolveImpl = null,
  ensureWorkerRegistryReadyImpl = ensureWorkerRegistryReady,
  topPath,
  loaderImpl,
  log = console,
  remediationMode = null,
} = {}) {
  const resolver = resolveImpl
    || ((args) => resolveRemediationWorkerClassWithFallback({ ...args, execFileImpl: null }));
  let accountPolicy = resolveImpl
    ? codexWorkerAccountPolicy('roles.remediator', primary, { env, topPath, loaderImpl }) : 'pinned';
  if (isAutomaticCodexAccountPolicy(accountPolicy)
    && !['codex', 'claude-code', 'clio-agent'].includes(String(job?.builderTag || '').trim().toLowerCase())) {
    accountPolicy = codexWorkerAccountPolicy('roles.registry.remediator.workerClass', primary, { env, topPath, loaderImpl });
  }
  await ensureWorkerRegistryReadyImpl({env});
  const routing = await resolver({
    primary,
    codexAccountPolicy: accountPolicy,
    ensureWorkerRegistryReadyImpl,
    fallbackWorkerClasses: remediationWorkerClassFallback(env, { topPath, loaderImpl }),
    job,
    nowMs: Number.isFinite(nowMs) ? nowMs : Date.now(),
    env,
    modelForClass: (workerClass) => remediatorModelForClass(workerClass, { job, env }),
    reviewerModels: nextRoundReviewerModels(job, { env, topPath, loaderImpl }),
    remediationMode,
    topPath,
    loaderImpl,
  });
  for (const refusal of routing?.modeRefusals || []) {
    log.warn?.(
      `[follow-up-remediation] remediation lane ${refusal.workerClass} refused in ${refusal.mode} mode ` +
        `(${refusal.reason}); selected ${routing.hold ? `hold (${routing.reason})` : routing.workerClass}`
    );
  }
  if (routing?.hold) return routing;
  const subjectRefusal = remediationSubjectRefusal(job, routing?.workerClass, { env, topPath, loaderImpl });
  if (subjectRefusal) return { ...routing, hold: true, reason: subjectRefusal };
  if (routing?.fellBack && !routing.authPath) {
    log.warn?.(
      `[follow-up-remediation] remediation-worker-class cap-fallback: ` +
        `routed=${routing.from} -> ${routing.workerClass} ` +
        `(routed remediator capped: ${routing.capSource || routing.primaryState}` +
        `${routing.resetAt ? `, resets ${routing.resetAt}` : ''}); ` +
        `auto-reverts when the routed harness recovers`
    );
  }
  if (routing?.reviewerReassignment) {
    log.warn?.(
      `[follow-up-remediation] reviewer-reassignment: ${routing.workerClass} remediates ${job?.repo}#${job?.prNumber}; ` +
        `the next review of its head moves ${routing.reviewerReassignment.from} -> ${routing.reviewerReassignment.to} ` +
        `(${routing.reviewerReassignment.reason})`
    );
  }
  return routing;
}

// `remediationWorker` audit for a fallback spawn: the class it replaced, why,
// and the candidates passed over. Pooled proposals are diagnostic only; the
// dispatcher's account receipt, rather than this preflight, identifies the run.
// Lanes the orchestration mode refused are recorded even without a class change
// (the corporate twin falling back to the personal Claude account).
export function remediatorFallbackAudit(routing) {
  const proposal = {
    ...(routing?.pooled ? { accountProposal: {
      identity: routing.identity, tokenAccountId: routing.tokenAccountId || null,
      brokerProvider: routing.brokerProvider || null, reason: routing.reason,
      evidenceGeneration: routing.evidenceGeneration || null,
    } } : {}),
    ...(routing?.modeRefusals?.length ? { modeRefusals: routing.modeRefusals } : {}),
    // The decision log of the reviewer change: which reviewer takes this head, and why.
    ...(routing?.reviewerReassignment ? { reviewerReassignment: routing.reviewerReassignment } : {}),
  };
  if (!routing?.fellBack) return proposal;
  return {
    ...proposal,
    fallbackFrom: routing.from,
    fallbackReason: routing.capSource || routing.reason,
    fallbackResolution: {
      reason: routing.reason,
      capSource: routing.capSource || null,
      primaryState: routing.primaryState || null,
      resetAt: routing.resetAt || null,
      candidateState: routing.candidateState || null,
      skipped: routing.skipped || [],
    },
  };
}
