// GEMNEONGONE-01: when Antigravity refuses the configured reviewer model, pick
// the best allowlisted model its own refusal says it still offers.
import { readWorkerClassAllowedModels } from './adapters/agent-runtime/local/remediation.mjs';
import { resolveGeminiRuntime } from './role-config.mjs';

const GENERATION_TOKEN = /^\d+(?:\.\d+)*$/u;

// The vendor renamed models by dropping the generation number
// ("Gemini 4 Neon (High)" -> "Gemini Neon (High)"). Only the allowlisted name
// may lose a number, and only when it carries exactly one.
export function unversionedAlias(name) {
  const tokens = name.split(/\s+/u);
  if (tokens.filter(token => GENERATION_TOKEN.test(token)).length !== 1) return null;
  return tokens.filter(token => !GENERATION_TOKEN.test(token)).join(' ');
}

// First allowlisted entry, in declared order, that the vendor offers.
function chooseLiveCatalogModel({ allowedModels = [], availableModels = [], refusedModel = '' } = {}) {
  const offered = new Set(availableModels.map(name => String(name).trim()).filter(Boolean));
  const refused = String(refusedModel).trim();
  for (const entry of allowedModels) {
    const name = String(entry).trim();
    if (name && name !== refused && offered.has(name)) return { model: name, matchRule: 'exact' };
    const alias = name && unversionedAlias(name);
    if (alias && alias !== refused && offered.has(alias)) return { model: alias, registryModel: name, matchRule: 'unversioned-alias' };
  }
  return null;
}

// Returns the pass-metadata record for one substitution, or null to keep the
// refusal behavior unchanged (any lookup problem is also "no substitute").
async function selectReviewerModelSubstitution({
  detail, env = process.env, resolveGeminiRuntimeImpl = resolveGeminiRuntime,
  readAllowedModelsImpl = readWorkerClassAllowedModels, log = console,
} = {}) {
  try {
    if (!detail?.availableModels?.length || resolveGeminiRuntimeImpl({ env }) !== 'antigravity') return null;
    const chosen = chooseLiveCatalogModel({
      allowedModels: await readAllowedModelsImpl('gemini-reviewer', { env }),
      availableModels: detail.availableModels, refusedModel: detail.refusedModel,
    });
    return chosen && { refusedModel: detail.refusedModel, chosenModel: chosen.model,
      source: 'live-catalog', matchRule: chosen.matchRule,
      ...(chosen.registryModel ? { registryModel: chosen.registryModel } : {}) };
  } catch (error) {
    log.warn?.(`[watcher] reviewer model substitution unavailable: ${error?.message || error}`);
    return null;
  }
}

export { chooseLiveCatalogModel, selectReviewerModelSubstitution };
