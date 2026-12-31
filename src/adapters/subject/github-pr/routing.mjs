/**
 * Reviewer routing for GitHub PR subjects.
 *
 * Routing accepts the adapter-normalized builderClass from
 * {@link ../../../kernel/contracts.d.ts SubjectState}; title-prefix parsing
 * is intentionally kept in the adapter layer.
 *
 * @typedef {import('../../../kernel/contracts.d.ts').SubjectState} SubjectState
 */

import { builderClassFromTitle, tagFromBuilderClass } from './title-tagging.mjs';
import {
  resolveDefaultReviewer as resolveDefaultReviewerFromConfig,
  resolveGeminiRuntime,
  resolveGrokReviewerMode,
  resolveGeminiReviewerMode as resolveGeminiReviewerModeFromConfig,
} from '../../../role-config.mjs';
import { AgentOSConfigError, loadConfigCached } from '../../../config-loader.mjs';
import { loadDomainConfig } from '../../../domain-config.mjs';
import { resolveReviewerRouteTableFromDomain } from '../../../domain-policy.mjs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

// ARC-12 note — `botTokenEnv` here is the FROZEN v1 identity surface. The v2
// architecture moves per-role GitHub bot identity into the comms adapter's
// delivery config, keyed by role id (see
// `adapters/comms/github-pr-comments/delivery-identity.mjs`), so the kernel and
// the role registry never see tokens. These entries are retained only because
// the live v1 watcher→reviewer.mjs dispatch path still reads `route.botTokenEnv`
// today; no v2 registry-driven dispatch consumes them yet (that lands in
// ARC-13). The token fields are removed from this table when the v1 dispatch
// path is decomposed (ARC-18/19) — not before, or the live reviewer breaks.
const DEFAULT_ROUTE_BY_BUILDER_CLASS = {
  codex: {
    reviewerModel: 'claude',
    botTokenEnv: 'GH_CLAUDE_REVIEWER_TOKEN',
  },
  'claude-code': {
    reviewerModel: 'codex',
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
  },
  'clio-agent': {
    // Clio dispatches codex workers; per cross-model review, the reviewer
    // is the OPPOSITE model from the writer — so clio-agent PRs go to
    // claude, not codex. (Today's value used to be 'codex', which was a
    // same-model assignment masquerading as cross-model.)
    reviewerModel: 'claude',
    botTokenEnv: 'GH_CLAUDE_REVIEWER_TOKEN',
  },
  gemini: {
    reviewerModel: 'codex',
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
  },
  pi: {
    reviewerModel: 'codex',
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
  },
  opencode: {
    reviewerModel: 'codex',
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
  },
  grok: {
    reviewerModel: 'codex',
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
  },
  hermes: {
    reviewerModel: 'codex',
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
  },
};
const ROUTE_BY_BUILDER_CLASS = Object.freeze({ ...DEFAULT_ROUTE_BY_BUILDER_CLASS });

const DEFAULT_REVIEWER_ENV = 'ADVERSARIAL_REVIEW_DEFAULT_REVIEWER';

// Gemini circuit-breaker / optional third reviewer.
//
// Default is `off`: activation is an explicit operator step after Antigravity
// accounts are provisioned. `fallback` selects gemini ONLY when the assigned
// primary cross-model reviewer is quota-capped (reusing the HRR
// quota-exhaustion signal). `always-on` selects gemini for the reviewable
// builder classes below. The governing config knob is `reviewer.gemini.mode`
// (resolved via role-config's file→env cascade); this module's pure helpers
// take the resolved mode as an argument so they stay trivially testable.
const GEMINI_REVIEWER_MODES = Object.freeze(['off', 'fallback', 'always-on']);
const DEFAULT_GEMINI_REVIEWER_MODE = 'off';
const GEMINI_REVIEWER_ROUTE = Object.freeze({
  reviewerModel: 'gemini',
  botTokenEnv: 'GH_GEMINI_REVIEWER_TOKEN',
});
// Builder classes gemini is permitted to review as the always-on third
// reviewer. Matches the SPEC §1 roster contract (gemini reviews
// [claude-code, codex, clio-agent]); pi/opencode/hermes keep their existing
// codex reviewer and are intentionally out of GMW-02 scope. `gemini` is NEVER
// in this set — that is the adversarial-integrity hard guard.
const GEMINI_REVIEWABLE_BUILDER_CLASSES = Object.freeze(['claude-code', 'codex', 'clio-agent']);

const REVIEWER_ROUTE_BY_MODEL = {
  grok: {
    reviewerModel: 'grok',
    botTokenEnv: 'GH_GROK_REVIEWER_TOKEN',
  },
  claude: {
    reviewerModel: 'claude',
    botTokenEnv: 'GH_CLAUDE_REVIEWER_TOKEN',
  },
  'claude-code': {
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

// Map each builder tag to the *writer* model it represents. Used by
// `isCrossModelReviewWaived` to detect when an env-pinned reviewer matches
// the writer (same-model = cross-model review guarantee waived).
// clio-agent's writer is codex (Clio dispatches codex workers), so its
// family is codex, not claude.
const REVIEWER_FAMILY_BY_BUILDER_CLASS = {
  codex: 'codex',
  'claude-code': 'claude',
  'clio-agent': 'codex',
  gemini: 'gemini',
  pi: 'pi',
  opencode: 'opencode',
  hermes: 'hermes',
  grok: 'grok',
};

function getReviewerRouteTable({
  rootDir = ROOT,
  domainId = 'code-pr',
  domainConfig = null,
  routeTable = null,
  loadDomainConfigImpl = loadDomainConfig,
} = {}) {
  if (routeTable) return routeTable;
  const resolvedDomainConfig = domainConfig || loadDomainConfigImpl(rootDir, domainId || 'code-pr');
  return resolveReviewerRouteTableFromDomain(resolvedDomainConfig, {
    fallbackRouteByBuilderClass: DEFAULT_ROUTE_BY_BUILDER_CLASS,
  });
}

function normalizeBuilderClass(builderClassInput, routeTable = ROUTE_BY_BUILDER_CLASS) {
  const raw = String(builderClassInput || '').trim().toLowerCase().replace(/^\[([^\]]+)\]$/, '$1');
  const builderClass = ({
    claude: 'claude-code',
    clio: 'clio-agent',
    'grok-api': 'grok',
    'grok-reviewer': 'grok',
    'remediator-grok': 'grok',
    'hammer-grok': 'grok',
    'remediator-gemini': 'gemini',
    'gemini-remediation': 'gemini',
    'grok-remediation': 'grok',
    'codex-remediation': 'codex',
    'codex-corp': 'codex',
    'remediator-codex': 'codex',
    'remediator-codex-corp': 'codex',
    'hammer': 'codex',
    'hammer-corp': 'codex',
    'claude-code-corp': 'claude-code',
    'claude-code-remediation': 'claude-code',
    'remediator-claude': 'claude-code',
    'remediator-claude-corp': 'claude-code',
    'hammer-claude': 'claude-code',
    'hammer-claude-corp': 'claude-code',
  })[raw] || raw;
  return Object.prototype.hasOwnProperty.call(routeTable || {}, builderClass)
    ? builderClass
    : null;
}

function normalizeReviewerModel(reviewerInput) {
  const reviewer = String(reviewerInput || '').trim().toLowerCase();
  if (!reviewer) return null;
  switch (reviewer) {
    // Integrity vocabulary only: no Grok execution route is registered here.
    case 'grok':
    case 'grok-remediation':
    case 'grok-api':
    case 'grok-reviewer':
    case 'remediator-grok':
    case 'hammer-grok':
      return 'grok';
    case 'claude':
    case 'claude-code':
    case 'claude-code-corp':
    case 'claude-reviewer':
    case 'claude-reviewer-corp':
    case 'remediator-claude':
    case 'remediator-claude-corp':
    case 'hammer-claude':
    case 'hammer-claude-corp':
      return 'claude';
    case 'codex':
    case 'codex-corp':
    case 'codex-reviewer':
    case 'remediator-codex':
    case 'remediator-codex-corp':
    case 'hammer':
    case 'hammer-corp':
      return 'codex';
    case 'remediator-gemini':
    case 'gemini':
    case 'gemini-reviewer':
      return 'gemini';
    default:
      return null;
  }
}

// Cascade-aware reviewer route resolver. Consults config.yaml FIRST
// (module → top → *.local) and env LAST per SPEC §3. Returns null when
// no pin is in effect (the per-tag cross-model routing in
// ROUTE_BY_BUILDER_CLASS then applies).
//
// `defaultReviewerRouteFromEnv` is preserved as the public name; the body
// delegates to the file-cascade resolver. `routeSubject` and the watcher's
// boot validator both consume this without changes.
function defaultReviewerRouteFromEnv(env = process.env, opts = {}) {
  return resolveDefaultReviewerFromConfig({
    env,
    reviewerRouteByModel: REVIEWER_ROUTE_BY_MODEL,
    ...opts,
  });
}

function validateDefaultReviewerRouteConfig(env = process.env, opts = {}) {
  defaultReviewerRouteFromEnv(env, opts);
  resolveGeminiRuntime({ env, ...opts });
}

function isCrossModelReviewWaived(builderClassInput, reviewerInput) {
  const builderClass = normalizeBuilderClass(builderClassInput);
  const reviewerModel = normalizeReviewerModel(reviewerInput);
  if (!builderClass || !reviewerModel) return false;
  return REVIEWER_FAMILY_BY_BUILDER_CLASS[builderClass] === reviewerModel;
}

// Every account/holder keeps its reviewer family refusal, including explicit last resorts.
export const CODEX_BUILDER_REVIEW_REFUSAL = 'Codex-family reviewer cannot review a Codex-family builder';
export function reviewerRefusesBuilder(builderClass, reviewerModel, {
  env = process.env, loaderImpl = loadConfigCached, ...configOptions
} = {}) {
  const builder = normalizeBuilderClass(builderClass);
  const actor = normalizeReviewerModel(reviewerModel);
  if (!builder || !actor || isCrossModelReviewWaived(builder, actor)) return true;
  if (actor === 'grok') {
    try {
      const cfg = loaderImpl({ env, ...configOptions });
      return cfg.get('grok.enabled', false) !== true
        || cfg.get('grok.reviewer.enabled', false) !== true;
    } catch {
      return true;
    }
  }
  return false;
}

function describeCrossModelReviewWaiver(builderClassInput, reviewerInput, env = process.env) {
  if (!isCrossModelReviewWaived(builderClassInput, reviewerInput)) {
    return null;
  }
  const configuredValue = env?.[DEFAULT_REVIEWER_ENV];
  const normalizedValue = normalizeReviewerModel(configuredValue);
  const renderedValue = configuredValue === undefined
    ? '(unset)'
    : JSON.stringify(String(configuredValue));
  return (
    `${DEFAULT_REVIEWER_ENV}=${renderedValue} pins reviewer=${reviewerInput} ` +
    `for builder=${builderClassInput}; the default cross-model review guarantee is waived ` +
    `for this pass${normalizedValue ? '' : ' by explicit routing state'}.`
  );
}

function normalizeGeminiReviewerMode(modeInput) {
  const mode = String(modeInput ?? '').trim().toLowerCase();
  if (mode === '') return DEFAULT_GEMINI_REVIEWER_MODE;
  if (GEMINI_REVIEWER_MODES.includes(mode)) return mode;
  throw new AgentOSConfigError(
    `reviewer.gemini.mode must be one of: ${GEMINI_REVIEWER_MODES.join(', ')}; got ${JSON.stringify(modeInput)}`,
    {
      key: 'reviewer.gemini.mode',
      expected: GEMINI_REVIEWER_MODES.join(', '),
      got: modeInput,
      allowed: GEMINI_REVIEWER_MODES,
    },
  );
}

function markOperatorPinnedRoute(route, operatorPinnedReviewer = false) {
  if (!route || !operatorPinnedReviewer) return route;
  Object.defineProperty(route, 'operatorPinnedReviewer', {
    value: true,
    enumerable: false,
    configurable: true,
  });
  return route;
}

function resolveGeminiReviewerModeForRoute({
  env = process.env,
  topPath,
  modulePaths,
  loaderImpl,
  geminiReviewerMode,
} = {}) {
  if (geminiReviewerMode !== undefined && geminiReviewerMode !== null) {
    return normalizeGeminiReviewerMode(geminiReviewerMode);
  }
  return resolveGeminiReviewerModeFromConfig({ env, topPath, modulePaths, loaderImpl });
}

// Adversarial-integrity hard guard: gemini may review any builder class EXCEPT
// its own family (a `[gemini]`-built PR). Unknown builder classes are not
// gemini-reviewable (fail-closed). This is the single source of truth the
// routing layer and tests assert against.
function geminiMayReviewBuilder(builderClassInput, routeTable = ROUTE_BY_BUILDER_CLASS) {
  const builderClass = normalizeBuilderClass(builderClassInput, routeTable);
  if (!builderClass) return false;
  return REVIEWER_FAMILY_BY_BUILDER_CLASS[builderClass] !== 'gemini';
}

// GEMINIREMEDIATE-01: a route can carry `excludedReviewerModels`, the models that
// produced part of the head under review (today: gemini after it remediated the
// PR). It is enumerable on purpose, so every `{ ...baseRoute }` downstream keeps it.
const GEMINI_REMEDIATED_HEAD_REASON = 'gemini-remediated-head';
export function routeExcludesReviewer(route, model) {
  const target = normalizeReviewerModel(model);
  if (!target) return false;
  return (Array.isArray(route?.excludedReviewerModels) ? route.excludedReviewerModels : [])
    .some((excluded) => normalizeReviewerModel(excluded) === target);
}

// applyGeminiReviewerRoute — layers the gemini always-on/fallback selection on
// top of an already-resolved cross-model `baseRoute`. Pure: the caller resolves
// `mode` (config cascade) and, for `fallback`, supplies `primaryReviewerQuotaCapped`
// (the HRR quota-exhaustion signal). Returns `baseRoute` unchanged when gemini
// does not apply, or a new route pinned to gemini with a `geminiReviewerSelection`
// provenance stamp.
//
// The integrity guard runs FIRST and unconditionally (even in `off` mode): if
// `baseRoute` already resolves gemini onto a gemini-built PR — which can only
// happen via an operator `roles.reviewer=gemini` pin — it is stripped back to
// the per-tag cross-model reviewer. Unlike the claude/codex same-model "waiver"
// path, gemini-on-gemini is never permitted.
function applyGeminiReviewerRoute({
  builderClass,
  baseRoute,
  mode,
  primaryReviewerQuotaCapped = false,
  routeTable = ROUTE_BY_BUILDER_CLASS,
  env = process.env,
  loaderImpl = loadConfigCached,
  topPath,
  modulePaths,
} = {}) {
  if (!baseRoute || baseRoute.configBroken) return baseRoute;
  const normalizedBuilder =
    normalizeBuilderClass(builderClass, routeTable) || normalizeBuilderClass(baseRoute.builderClass, routeTable);
  const baseIsGemini = normalizeReviewerModel(baseRoute.reviewerModel) === 'gemini';
  if (!baseIsGemini && reviewerRefusesBuilder(normalizedBuilder, baseRoute.reviewerModel, {
    env, loaderImpl, topPath, modulePaths,
  })) {
    const crossModel = routeTable[normalizedBuilder];
    if (!crossModel || reviewerRefusesBuilder(normalizedBuilder, crossModel.reviewerModel, {
      env, loaderImpl, topPath, modulePaths,
    })) return null;
    return { ...baseRoute, reviewerModel: crossModel.reviewerModel, botTokenEnv: crossModel.botTokenEnv };
  }

  // Hard guard: gemini must NEVER review a gemini-built PR, no matter how the
  // gemini reviewer was selected. Fall back to the per-tag cross-model route.
  const geminiExcluded = routeExcludesReviewer(baseRoute, 'gemini');
  const geminiBuilt = Boolean(normalizedBuilder) && !geminiMayReviewBuilder(normalizedBuilder, routeTable);
  if (baseIsGemini && normalizedBuilder && (geminiBuilt || geminiExcluded)) {
    const crossModel = routeTable[normalizedBuilder];
    return {
      ...baseRoute,
      reviewerModel: crossModel.reviewerModel,
      botTokenEnv: crossModel.botTokenEnv,
      ...(geminiBuilt ? {
        geminiIntegrityGuard: {
          blockedReviewerModel: 'gemini',
          builderClass: normalizedBuilder,
          fellBackTo: crossModel.reviewerModel,
        },
      } : {
        reviewerReassignment: {
          from: 'gemini', to: crossModel.reviewerModel, reason: GEMINI_REMEDIATED_HEAD_REASON,
        },
      }),
    };
  }

  const normalizedMode = normalizeGeminiReviewerMode(mode);
  if (normalizedMode === 'off') return baseRoute;
  // Base already routes to gemini for a non-gemini builder (e.g. operator pin) —
  // cross-model already satisfied, nothing to layer on.
  if (baseIsGemini) return baseRoute;
  // Explicit operator reviewer pins are stronger than the Gemini default layer.
  // The Gemini-on-Gemini hard guard above still applies to a Gemini pin.
  if (baseRoute.operatorPinnedReviewer) return baseRoute;
  if (!normalizedBuilder || !geminiMayReviewBuilder(normalizedBuilder, routeTable)) return baseRoute;
  if (!GEMINI_REVIEWABLE_BUILDER_CLASSES.includes(normalizedBuilder)) return baseRoute;
  if (normalizedMode === 'fallback' && !primaryReviewerQuotaCapped) return baseRoute;
  // Gemini produced part of this head (it remediated an earlier round), so the
  // default Gemini layer is withheld: the cross-model reviewer keeps the route.
  if (geminiExcluded) {
    return {
      ...baseRoute,
      reviewerReassignment: {
        from: 'gemini', to: baseRoute.reviewerModel, reason: GEMINI_REMEDIATED_HEAD_REASON, mode: normalizedMode,
      },
    };
  }

  return {
    ...baseRoute,
    reviewerModel: GEMINI_REVIEWER_ROUTE.reviewerModel,
    botTokenEnv: GEMINI_REVIEWER_ROUTE.botTokenEnv,
    geminiReviewerSelection: {
      mode: normalizedMode,
      replacedReviewerModel: baseRoute.reviewerModel,
      reason:
        normalizedMode === 'fallback'
          ? 'primary-reviewer-quota-capped'
          : 'always-on-third-reviewer',
    },
  };
}

// Layer per-row Grok capacity after Gemini; mode and quota signal are supplied.
function applyGrokReviewerRoute({ builderClass, baseRoute, mode,
  primaryReviewerQuotaCapped = false, env = process.env, loaderImpl = loadConfigCached,
  topPath, modulePaths, routeTable = ROUTE_BY_BUILDER_CLASS,
} = {}) {
  if (!baseRoute || baseRoute.configBroken) return baseRoute;
  const builder = builderClass || baseRoute.builderClass;
  const refused = reviewerRefusesBuilder(builder, 'grok', { env, loaderImpl, topPath, modulePaths });
  const excluded = routeExcludesReviewer(baseRoute, 'grok');
  if (baseRoute.reviewerModel === 'grok' && (refused || excluded)) {
    const crossModel = routeTable[normalizeBuilderClass(builder, routeTable)];
    if (!crossModel || reviewerRefusesBuilder(builder, crossModel.reviewerModel, { env, loaderImpl, topPath, modulePaths })) return null;
    return { ...baseRoute, ...crossModel };
  }
  if (baseRoute.operatorPinnedReviewer
    || baseRoute.reviewerModel === 'grok' || mode !== 'fallback'
    || !primaryReviewerQuotaCapped || excluded || refused) return baseRoute;
  return { ...baseRoute, ...REVIEWER_ROUTE_BY_MODEL.grok,
    grokReviewerSelection: { mode, replacedReviewerModel: baseRoute.reviewerModel,
      reason: 'primary-reviewer-quota-capped' } };
}

function applyEffectiveReviewerRoute(options = {}) {
  return applyGeminiReviewerRoute(options);
}

function applyGeminiIntegrityGuard(route, routeTable = ROUTE_BY_BUILDER_CLASS, configOptions = {}) {
  return applyGeminiReviewerRoute({
    builderClass: route?.builderClass,
    baseRoute: route,
    mode: 'off',
    routeTable,
    ...configOptions,
  });
}

// reviewer-roster debug surface (SPEC §1 mockup). Returns, for each reviewer
// model, both the effective default route matrix and the broader cross-model
// eligibility matrix. The default matrix is computed through
// `routeSubject` so operator-facing output cannot drift from
// routePR()/watcher dispatch semantics.
const ROSTER_REVIEWER_MODELS = Object.freeze(['claude', 'codex', 'gemini', 'grok']);
const REVIEWER_MODEL_FAMILY = Object.freeze({ claude: 'claude', codex: 'codex', gemini: 'gemini' });

function geminiRosterNote(mode) {
  switch (mode) {
    case 'always-on':
      return 'always-on, GMW';
    case 'fallback':
      return 'fallback: only when primary reviewer quota-capped, GMW';
    case 'off':
      return 'off: not selected, GMW';
    default:
      return 'GMW';
  }
}

function reviewerRoster({
  mode = DEFAULT_GEMINI_REVIEWER_MODE,
  grokMode = 'always-on',
  routeTable = ROUTE_BY_BUILDER_CLASS,
  ...configOptions
} = {}) {
  const normalizedMode = normalizeGeminiReviewerMode(mode);
  const builderClasses = Object.keys(routeTable);
  return ROSTER_REVIEWER_MODELS.map((reviewerModel) => {
    const family = REVIEWER_MODEL_FAMILY[reviewerModel];
    const eligibleBuilderClasses = builderClasses.filter((builderClass) => {
      if (reviewerModel === 'grok') {
        return !reviewerRefusesBuilder(builderClass, 'grok', configOptions);
      }
      if (reviewerModel === 'gemini') {
        return GEMINI_REVIEWABLE_BUILDER_CLASSES.includes(builderClass);
      }
      return REVIEWER_FAMILY_BY_BUILDER_CLASS[builderClass] !== family;
    });
    const defaultBuilderClasses = builderClasses.filter((builderClass) => {
      const route = routeSubject({ builderClass }, {
        ...configOptions,
        geminiReviewerMode: normalizedMode,
        grokReviewerMode: grokMode,
        routeTable,
      });
      return route?.reviewerModel === reviewerModel;
    });
    return {
      reviewerModel,
      defaultBuilderClasses,
      eligibleBuilderClasses,
      note: reviewerModel === 'gemini' ? geminiRosterNote(normalizedMode)
        : reviewerModel === 'grok' ? `${grokMode}: requires enabled Grok reviewer lane` : null,
    };
  });
}

function formatReviewerRoster(roster) {
  return roster
    .map(({ reviewerModel, defaultBuilderClasses, eligibleBuilderClasses, note }) => {
      const line = (
        `  ${String(reviewerModel).padEnd(8)} -> ` +
        `default: [${defaultBuilderClasses.join(', ')}]; ` +
        `eligible: [${eligibleBuilderClasses.join(', ')}]`
      );
      return note ? `${line}   (${note})` : line;
    })
    .join('\n');
}

function configBrokenRoute(builderClass, err) {
  return {
    configBroken: true,
    error: err,
    builderClass,
    tag: tagFromBuilderClass(builderClass),
    reviewerModel: null,
    botTokenEnv: null,
  };
}

function baseRouteForSubject(builderClass, {
  env,
  topPath,
  modulePaths,
  loaderImpl,
  routeTable = ROUTE_BY_BUILDER_CLASS,
  domainId = 'code-pr',
  grokReviewerMode,
  excludedReviewerModels = [],
} = {}) {
  let route;
  let operatorPinnedReviewer = false;
  try {
    const pinnedRoute = defaultReviewerRouteFromEnv(env, { topPath, modulePaths, loaderImpl });
    operatorPinnedReviewer = Boolean(pinnedRoute);
    route = pinnedRoute || routeTable[builderClass];
    if (domainId === 'code-pr' && !pinnedRoute
      && (grokReviewerMode ?? resolveGrokReviewerMode({ env, loaderImpl, topPath, modulePaths })) === 'always-on'
      && !routeExcludesReviewer({ excludedReviewerModels }, 'grok')
      && !reviewerRefusesBuilder(builderClass, 'grok', {
      env, ...(loaderImpl ? { loaderImpl } : {}), topPath, modulePaths,
    }) && route.reviewerModel !== 'grok') route = {
      ...REVIEWER_ROUTE_BY_MODEL.grok,
      grokReviewerSelection: {
        mode: 'always-on',
        replacedReviewerModel: route.reviewerModel,
        reason: 'always-on-base-route',
      },
    };
  } catch (err) {
    if (err && err.name === 'AgentOSConfigError') {
      return configBrokenRoute(builderClass, err);
    }
    throw err;
  }
  const resolvedRoute = markOperatorPinnedRoute(
    applyGeminiIntegrityGuard({
      builderClass,
      tag: tagFromBuilderClass(builderClass),
      reviewerModel: route.reviewerModel,
      botTokenEnv: route.botTokenEnv,
      ...(route.grokReviewerSelection ? { grokReviewerSelection: route.grokReviewerSelection } : {}),
      ...(excludedReviewerModels.length ? { excludedReviewerModels: [...excludedReviewerModels] } : {}),
    }, routeTable, { env, loaderImpl, topPath, modulePaths }),
    operatorPinnedReviewer,
  );
  if (!resolvedRoute) return null;
  Object.defineProperty(resolvedRoute, 'routeTable', {
    value: routeTable,
    enumerable: false,
    configurable: true,
  });
  return resolvedRoute;
}

// CFG-02 round-1 review B3 fix (2026-05-30): catch AgentOSConfigError
// so a runtime edit to `config.yaml` (or `~/agent-os/config.yaml`) that
// violates the strict schema cannot blow up the per-PR processing loop
// in `watcher.mjs`. Returns a sentinel `{ configBroken: true, error,
// builderClass }` instead of throwing. Callers that want the legacy
// throw-on-bad-config behavior should use the explicit boot-time
// validator (`validateDefaultReviewerRouteConfig`) at startup, which is
// already wired in `watcher.mjs:main()`.
function routeSubject(subject, {
  env = process.env,
  topPath,
  modulePaths,
  loaderImpl,
  geminiReviewerMode,
  grokReviewerMode,
  grokPrimaryReviewerQuotaCapped = false,
  primaryReviewerQuotaCapped = false,
  applyGeminiReviewerMode = true,
  excludedReviewerModels = [],
  domainId = subject?.ref?.domainId || subject?.domainId || 'code-pr',
  rootDir = ROOT,
  domainConfig = null,
  routeTable: suppliedRouteTable = null,
  loadDomainConfigImpl = loadDomainConfig,
} = {}) {
  const routeTable = getReviewerRouteTable({
    rootDir,
    domainId,
    domainConfig,
    routeTable: suppliedRouteTable,
    loadDomainConfigImpl,
  });
  const builderClass = normalizeBuilderClass(subject?.builderClass, routeTable);
  if (!builderClass) return null;
  const baseRoute = baseRouteForSubject(builderClass, { env, topPath, modulePaths, loaderImpl, routeTable, domainId, grokReviewerMode, excludedReviewerModels });
  if (baseRoute?.configBroken || !applyGeminiReviewerMode) return baseRoute;
  try {
    const mode = resolveGeminiReviewerModeForRoute({
      env,
      topPath,
      modulePaths,
      loaderImpl,
      geminiReviewerMode,
    });
    const geminiRoute = applyEffectiveReviewerRoute({
      builderClass,
      baseRoute,
      mode,
      primaryReviewerQuotaCapped,
      routeTable,
      env, loaderImpl, topPath, modulePaths,
    });
    return domainId === 'code-pr' ? applyGrokReviewerRoute({ builderClass, baseRoute: geminiRoute,
      mode: grokReviewerMode ?? resolveGrokReviewerMode({ env, loaderImpl, topPath, modulePaths }),
      primaryReviewerQuotaCapped: grokPrimaryReviewerQuotaCapped,
      env, loaderImpl, topPath, modulePaths, routeTable,
    }) : geminiRoute;
  } catch (err) {
    if (err && err.name === 'AgentOSConfigError') {
      return configBrokenRoute(builderClass, err);
    }
    throw err;
  }
}

function linearIssuePrefix(options = {}) {
  const configOptions = {
    env: options.env || process.env,
    topPath: options.topPath,
    modulePaths: options.modulePaths,
  };
  const loader = options.loaderImpl !== undefined ? options.loaderImpl : loadConfigCached;
  const cfg = loader(configOptions);
  const value = cfg.get('linear.issue_prefix', 'LAC');
  return String(value || 'LAC').trim() || 'LAC';
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractLinearTicketId(title, options = {}) {
  const prefix = linearIssuePrefix(options);
  const match = String(title || '').match(
    new RegExp(`\\b(${escapeRegExp(prefix)}-\\d+)\\b`, 'i')
  );
  return match ? match[1].toUpperCase() : null;
}

function routePR(prTitle, subject = null, options = {}) {
  const routeTable = getReviewerRouteTable({
    rootDir: options.rootDir || ROOT,
    domainId: options.domainId || subject?.ref?.domainId || subject?.domainId || 'code-pr',
    domainConfig: options.domainConfig || null,
    routeTable: options.routeTable || null,
    loadDomainConfigImpl: options.loadDomainConfigImpl || loadDomainConfig,
  });
  const builderClass = normalizeBuilderClass(
    subject?.builderClass || builderClassFromTitle(prTitle),
    routeTable,
  );
  if (!builderClass) return null;
  const route = routeSubject({ ...subject, builderClass }, { ...options, routeTable });
  if (!route) return null;
  // CFG-02 round-1 review B3 fix: propagate the config-broken sentinel
  // so the caller can route to a dedicated disposition instead of
  // dereferencing null reviewerModel/botTokenEnv.
  if (route.configBroken) return route;
  return {
    builderClass,
    tag: route.tag,
    reviewerModel: route.reviewerModel,
    botTokenEnv: route.botTokenEnv,
    ...(route.grokReviewerSelection ? { grokReviewerSelection: route.grokReviewerSelection } : {}),
    ...(route.geminiReviewerSelection ? { geminiReviewerSelection: route.geminiReviewerSelection } : {}),
    ...(route.geminiIntegrityGuard ? { geminiIntegrityGuard: route.geminiIntegrityGuard } : {}),
    ...(route.reviewerReassignment ? { reviewerReassignment: route.reviewerReassignment } : {}),
    ...(route.excludedReviewerModels ? { excludedReviewerModels: route.excludedReviewerModels } : {}),
    linearTicketId: extractLinearTicketId(prTitle, options),
  };
}

// `resolveDefaultReviewer` is the CFG-02 cascade-aware name. It returns
// the same route object as `defaultReviewerRouteFromEnv` (or null when no
// pin is in effect); callers/tests targeting the new API can import it
// directly. `defaultReviewerRouteFromEnv` is preserved as the back-compat
// alias and continues to work unchanged for existing call sites.
const resolveDefaultReviewer = defaultReviewerRouteFromEnv;

export {
  DEFAULT_REVIEWER_ENV,
  DEFAULT_GEMINI_REVIEWER_MODE,
  GEMINI_REMEDIATED_HEAD_REASON,
  GEMINI_REVIEWER_MODES,
  GEMINI_REVIEWABLE_BUILDER_CLASSES,
  extractLinearTicketId,
  REVIEWER_ROUTE_BY_MODEL,
  ROUTE_BY_BUILDER_CLASS,
  applyEffectiveReviewerRoute,
  applyGeminiIntegrityGuard,
  applyGeminiReviewerRoute,
  applyGrokReviewerRoute,
  describeCrossModelReviewWaiver,
  defaultReviewerRouteFromEnv,
  formatReviewerRoster,
  geminiMayReviewBuilder,
  getReviewerRouteTable,
  isCrossModelReviewWaived,
  normalizeBuilderClass,
  normalizeGeminiReviewerMode,
  normalizeReviewerModel,
  resolveDefaultReviewer,
  reviewerRoster,
  routePR,
  routeSubject,
  validateDefaultReviewerRouteConfig,
};
