import { checkItemState, latestCheckRollupItems } from './checks-summary.mjs';
import { validationScopePaths } from './remediation-scope-paths.mjs';

// Required status declarations bind both the context and, where prescribed,
// the GitHub App. A completed check is evidence only for its own commit.
export async function readRequiredScopeEvidence({ repo, baseRef, heads, paths, read, pages, readText }) {
  if (!baseRef || !paths.length) return [];
  const requested = new Set(paths);
  const admitted = new Map();
  const base = encodeURIComponent(baseRef);
  const rules = await pages(`repos/${repo}/rules/branches/${base}`);
  const required = new Map();
  const add = (context, app) => {
    if (typeof context !== 'string' || !context) return;
    if (!required.has(context)) required.set(context, new Set());
    if (Number.isSafeInteger(app) && app > 0) required.get(context).add(app);
  };
  for (const rule of rules.filter(item => item?.type === 'required_status_checks')) {
    if (!Array.isArray(rule.parameters?.required_status_checks)) throw new Error('invalid required check rules');
    for (const check of rule.parameters.required_status_checks) add(check.context, check.integration_id);
  }
  try {
    const classic = await read(`repos/${repo}/branches/${base}/protection/required_status_checks`);
    if (!Array.isArray(classic.contexts) && !Array.isArray(classic.checks)) throw new Error('invalid required checks');
    for (const context of classic.contexts ?? []) add(context);
    for (const check of classic.checks ?? []) add(check.context, check.app_id);
  } catch (error) {
    if (!/HTTP 404\b/u.test(String(error.stderr ?? error.message))) throw error;
  }
  if (!required.size) return [];
  const remember = (text, check, via) => {
    for (const path of validationScopePaths(text)) {
      if (requested.has(path) && !admitted.has(path)) admitted.set(path, { path, source: 'ci', check, via });
    }
  };
  for (const head of new Set(heads)) {
    let checks = [];
    try { checks = await pages(`repos/${repo}/commits/${head}/check-runs`, 'check_runs'); }
    catch { /* The combined status can still supply evidence. */ }
    const latest = latestCheckRollupItems(checks.filter(row => row?.head_sha === head).map(row => ({ ...row,
      startedAt: row.started_at, createdAt: row.created_at, completedAt: row.completed_at })));
    for (const row of latest) {
      const apps = required.get(row.name);
      if (!apps || (apps.size && !apps.has(row.app?.id)) || row.status !== 'completed'
        || checkItemState(row) !== 'FAILURE' || !Number.isSafeInteger(row.id) || row.id <= 0) continue;
      for (const text of [row.output?.title, row.output?.summary, row.output?.text]) remember(text, row.name, 'output');
      if (admitted.size === requested.size) return [...admitted.values()];
      if (row.output?.annotations_count > 0) {
        try {
          const annotations = await pages(`repos/${repo}/check-runs/${row.id}/annotations`);
          for (const annotation of annotations.filter(item => item?.annotation_level === 'failure')) {
            if (typeof annotation.path === 'string') remember(JSON.stringify(annotation.path), row.name, 'failure location');
            remember(annotation.title, row.name, 'output');
            remember(annotation.message, row.name, 'output');
          }
        } catch { /* Check output can independently supply evidence. */ }
      }
      if (admitted.size === requested.size) return [...admitted.values()];
      const job = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/actions\/runs\/[1-9]\d*\/job\/([1-9]\d*)(?:\?pr=[1-9]\d*)?$/iu.exec(row.details_url ?? '');
      if (readText && row.app?.slug === 'github-actions' && job?.[1].toLowerCase() === repo.toLowerCase()) {
        try {
          const log = await readText(`repos/${repo}/actions/jobs/${job[2]}/logs`);
          for (const [, command] of log.matchAll(/##\[group\]Run ([^\r\n]+)/gu)) remember(command, row.name, 'command');
          remember(log, row.name, 'output');
        }
        catch { /* Missing logs grant no scope. */ }
      }
      if (admitted.size === requested.size) return [...admitted.values()];
    }
    if ([...required.values()].some(apps => apps.size === 0)) {
      try {
        const status = await read(`repos/${repo}/commits/${head}/status`);
        if (status.sha !== head || !Array.isArray(status.statuses)) continue;
        for (const item of status.statuses) {
          if (required.get(item.context)?.size === 0 && ['failure', 'error'].includes(item.state)) {
            remember(item.description, item.context, 'output');
          }
        }
      } catch { /* Unavailable status evidence grants no scope. */ }
    }
    if (admitted.size === requested.size) break;
  }
  return [...admitted.values()];
}

export async function scopeEvidencePages(call, path, key) {
  const payload = JSON.parse(await call(['api', '--paginate', '--slurp', `${path}?per_page=100`]));
  if (!Array.isArray(payload) || !payload.length) throw new Error('invalid check evidence pages');
  const rows = payload.flatMap(page => {
    const items = key ? page?.[key] : page;
    if (!Array.isArray(items)) throw new Error('invalid check evidence page');
    return items;
  });
  if (key && payload.some(page => page.total_count !== rows.length)) throw new Error('incomplete check evidence');
  return rows;
}
