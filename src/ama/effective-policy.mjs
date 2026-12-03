import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import Database from 'better-sqlite3';
import { loadConfigCached } from '../config-loader.mjs';
import { loadDomainConfig } from '../domain-config.mjs';
import { resolveMergeAuthorityConfigFromDomain } from '../domain-policy.mjs';

// Use the same module and domain precedence as AMA closure orchestration.
export function loadEffectiveMergeAuthorityConfig({
  rootDir = fileURLToPath(new URL('../../', import.meta.url)),
  domainId = 'code-pr',
  loadConfigImpl = loadConfigCached,
} = {}) {
  const loaded = loadConfigImpl({ modulePaths: [join(rootDir, 'config.yaml')] });
  return resolveMergeAuthorityConfigFromDomain(loadDomainConfig(rootDir, domainId),
    loaded.getMergeAuthorityConfig(), { fallbackSources: loaded.sources || {} });
}

export function requiresNonBlockingRemediation(policy) {
  return (policy?.strictNonBlockingRemediation ?? policy?.strictMode) !== false;
}

export function resolveMergeAuthorityStrictMode({
  rootDir, repo, prNumber, loadPolicyImpl = loadEffectiveMergeAuthorityConfig,
} = {}) {
  let db;
  try {
    const dbPath = join(rootDir, 'data', 'reviews.db');
    if (!repo || !prNumber || !existsSync(dbPath)) return true;
    db = new Database(dbPath, { readonly: true, fileMustExist: true, timeout: 1000 });
    const row = db.prepare('SELECT domain_id FROM reviewed_prs WHERE repo = ? AND pr_number = ?')
      .get(repo, prNumber);
    if (!row) return true;
    // Only an existing legacy row can inherit the code-pr domain.
    const domainId = row.domain_id ?? 'code-pr';
    return requiresNonBlockingRemediation(loadPolicyImpl({ rootDir, domainId }));
  } catch {
    return true;
  } finally {
    db?.close();
  }
}
