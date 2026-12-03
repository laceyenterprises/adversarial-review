import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

function validateReviewerRuntimeConfig(config) {
  if (String(config?.reviewerRuntime || '').trim().toLowerCase() === 'acpx') {
    throw new Error('reviewerRuntime: ACPX reviewer runtime has been removed; use cli-direct, agent-os-hq, agent-runtime or fixture-stub');
  }
}

function validateMergeAuthorityConfig(config) {
  if (String(config?.workerClass ?? '').trim() === 'hammer-grok'
    || (Array.isArray(config?.workerClassFallback) ? config.workerClassFallback : [config?.workerClassFallback])
      .some(value => String(value ?? '').trim() === 'hammer-grok')) {
    throw new Error('[domain-config] grok-closer-pending-merge-authority-v2');
  }
}

/**
 * Load a domain configuration document (`domains/<id>.json`).
 *
 * Kept dependency-free (no adapter/DB imports) so the reviewer and remediator
 * can resolve their domain-declared `promptSet` at module load without pulling
 * the reviewer-runtime adapter graph into their import chains.
 *
 * @param {string} rootDir - repository root containing the `domains/` directory
 * @param {string} domainId - domain id, e.g. `code-pr`
 * @returns {object} parsed domain config
 */
function loadDomainConfig(rootDir, domainId) {
  let raw;
  try {
    raw = readFileSync(join(rootDir, 'domains', `${domainId}.json`), 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      // Let resolvePromptSet throw its classified missing-domain-config
      // PromptSetResolutionError instead of a bare ENOENT (review finding
      // on #614): the error-classification contract is the caller's.
      return null;
    }
    throw err;
  }
  const config = JSON.parse(raw);
  for (const [repo, reference] of Object.entries(config?.remediationCloneReferences ?? {})) {
    if (typeof reference === 'string' && reference.startsWith('~/')) {
      const base = process.env.ADVERSARIAL_CLONE_REFERENCE_HOME || homedir();
      if (!isAbsolute(base)) {
        throw new Error('ADVERSARIAL_CLONE_REFERENCE_HOME must be an absolute path');
      }
      config.remediationCloneReferences[repo] = join(base, reference.slice(2));
    }
  }
  validateReviewerRuntimeConfig(config);
  validateMergeAuthorityConfig(config?.mergeAuthority);
  return config;
}

export { loadDomainConfig, validateReviewerRuntimeConfig, validateMergeAuthorityConfig };
