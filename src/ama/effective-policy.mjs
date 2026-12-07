import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import Database from 'better-sqlite3';
import { loadConfigCached } from '../config-loader.mjs';
import { loadDomainConfig } from '../domain-config.mjs';
import { resolveMergeAuthorityConfigFromDomain } from '../domain-policy.mjs';
import { isMergeDisabledForRepository } from '../merge-disabled-repositories.mjs';
import { isKbRepository } from '../kb-repository.mjs';

// Use the same module and domain precedence as AMA closure orchestration.
export function loadEffectiveMergeAuthorityConfig({
  rootDir = fileURLToPath(new URL('../../', import.meta.url)),
  domainId,
  repo,
  prNumber,
  loadConfigImpl = loadConfigCached,
} = {}) {
  const loaded = loadConfigImpl({ modulePaths: [join(rootDir, 'config.yaml')] });
  const prScoped = repo != null || prNumber != null;
  const recordedDomain = domainId ?? (prScoped ? readMergeAuthorityDomain({ rootDir, repo, prNumber }) : 'code-pr');
  const domain = loadDomainConfig(rootDir, recordedDomain ?? 'code-pr');
  const policy = resolveMergeAuthorityConfigFromDomain(domain,
    loaded.getMergeAuthorityConfig(), { fallbackSources: loaded.sources || {} });
  if (!recordedDomain || (recordedDomain !== 'code-pr' && !domain)
    // KBCLOSE-01: knowledge-base findings are remediated, never deferred.
    || (repo != null && isKbRepository(repo))) {
    return { ...policy, strictNonBlockingRemediation: true };
  }
  return policy;
}

export function requiresNonBlockingRemediation(policy) {
  return policy?.strictNonBlockingRemediation === true;
}

// An existing legacy row can inherit code-pr policy. Missing evidence cannot.
export function readMergeAuthorityDomain({ rootDir, repo, prNumber } = {}) {
  let db;
  try {
    const dbPath = join(rootDir, 'data', 'reviews.db');
    if (!repo || !prNumber || !existsSync(dbPath)) return null;
    db = new Database(dbPath, { readonly: true, fileMustExist: true, timeout: 1000 });
    const row = db.prepare('SELECT domain_id FROM reviewed_prs WHERE repo = ? AND pr_number = ?')
      .get(repo, prNumber);
    if (row) return row.domain_id ?? 'code-pr';
    // Legacy rows can differ from the spelling in the job. Keep exact matches
    // preferred and avoid guessing which domain owns ambiguous legacy rows.
    const matches = db.prepare('SELECT domain_id FROM reviewed_prs WHERE repo = ? COLLATE NOCASE AND pr_number = ? LIMIT 2')
      .all(repo, prNumber);
    return matches.length === 1 ? matches[0].domain_id ?? 'code-pr' : null;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

// RDXCOMMENTONLY-01: deferring advisory findings assumes an autonomous merge
// path will land the PR. Where merge authority is disabled for the repository
// nothing merges, so the findings stay owed to a remediation round.
export function resolveMergeAuthorityStrictMode({
  rootDir, repo, prNumber, domainId = readMergeAuthorityDomain({ rootDir, repo, prNumber }),
  loadPolicyImpl = loadEffectiveMergeAuthorityConfig,
} = {}) {
  if (!domainId) return true;
  try {
    const policy = loadPolicyImpl({ rootDir, domainId });
    return requiresNonBlockingRemediation(policy) || isMergeDisabledForRepository(policy, repo)
      || isKbRepository(repo);
  } catch {
    return true;
  }
}

// RDXCOMMENTONLY-02: where merge authority is disabled nothing hands the PR to
// the hammer, so a single-review job still owes its automatic remediation round.
// Same loader and matcher as the strict-mode resolver; an unreadable policy
// leaves the repository treated as merge-enabled (the unchanged behaviour).
export function isMergeDisabledForJobRepository({
  rootDir, repo, prNumber, domainId,
  loadPolicyImpl = loadEffectiveMergeAuthorityConfig,
} = {}) {
  const resolvedDomain = !domainId || domainId === 'code-pr'
    ? readMergeAuthorityDomain({ rootDir, repo, prNumber }) : domainId;
  if (!resolvedDomain) return false;
  try {
    return isMergeDisabledForRepository(loadPolicyImpl({ rootDir, domainId: resolvedDomain }), repo);
  } catch {
    return false;
  }
}
