import { lstatSync, readFileSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic } from '../atomic-write.mjs';
import { resolveHqRoot } from '../hq-root.mjs';

export function releaseLegacyValidationHoldsAtStartup() {
  try {
    releaseLegacyValidationHolds(resolveHqRoot());
  } catch (error) {
    console.warn(`[watcher] legacy validation hold migration incomplete (${error.code || 'unknown'})`);
  }
}

// Startup migration. The resolved hold is the durable discard receipt for HQ's
// old decision reader. Leave legacy bundles and decision history untouched.
export function releaseLegacyValidationHolds(hqRoot, { logger = console, now = () => new Date().toISOString() } = {}) {
  const audit = join(hqRoot, 'dispatch', 'audit');
  const marker = join(audit, 'legacy-validation-holds-released.json');
  if (lstatSync(marker, { throwIfNoEntry: false })) return;
  const store = join(audit, 'deferred-source-custody');
  if (!lstatSync(store, { throwIfNoEntry: false })?.isDirectory()) return;
  const dirs = root => readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
  for (const owner of dirs(store)) for (const repo of dirs(join(store, owner))) {
    const repository = join(store, owner, repo);
    for (const pr of dirs(repository).filter(name => /^pr-[1-9]\d*$/.test(name))) {
      for (const head of dirs(join(repository, pr)).filter(name => /^[a-f0-9]{40}$/.test(name))) {
        const path = join(repository, pr, head, 'hold.json');
        if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) continue;
        let hold;
        try { hold = JSON.parse(readFileSync(path, 'utf8')); }
        catch (error) { if (!(error instanceof SyntaxError)) throw error; }
        if (hold?.resolution || (hold?.schemaVersion === 1 && hold.continuedAt)) continue;
        const resolution = { action: 'discard-remediation', at: now() };
        if (hold?.schemaVersion === 1) {
          writeFileAtomic(path, JSON.stringify({ ...hold, continuedAt: resolution.at, resolution }), { mode: 0o600 });
        } else {
          // An unreadable legacy snapshot cannot serve as a live hold.
          renameSync(path, join(repository, pr, head, 'discard-remediation.json'));
        }
        logger.log(JSON.stringify({ event: 'ama_closer.legacy_validation_hold_released', repo: `${owner}/${repo}`,
          prNumber: Number(pr.slice(3)), headSha: head, attempt: hold?.attempt, ...resolution }));
      }
    }
  }
  writeFileAtomic(marker, JSON.stringify({ completedAt: now() }), { mode: 0o600 });
}
