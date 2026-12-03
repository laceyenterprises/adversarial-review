import { execGhWithRetry } from './gh-cli.mjs';
import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';

// The repository's Test workflow uses different job names for full runs.
// Other repositories can have different trigger and check contracts.
const REPOSITORY = 'laceyenterprises/adversarial-review';
const PR_CHECKS = Object.freeze(['npm test (Node 22)', 'npm test (Node 26)']);
const ACTIVE_RUN_STATES = new Set(['queued', 'in_progress', 'requested', 'waiting', 'pending']);
const PAGE_SIZE = 20;
const RECHECK_MS = 5 * 60 * 1000;
const observations = new Map();

export function pullRequestCiContexts(repo, baseBranch) {
  return repo?.toLowerCase() === REPOSITORY && baseBranch === 'main' ? PR_CHECKS : [];
}

async function readDelivery({ repo, prNumber, headSha, execFileImpl, env }) {
  const timeoutMs = loadAwareTimeoutMs(3000);
  try {
    const { stdout } = await execGhWithRetry({
      execFileImpl, env,
      args: ['api', `repos/${repo}/actions/workflows/test.yml/runs?head_sha=${headSha}&per_page=${PAGE_SIZE}`],
      timeoutMs, totalTimeoutMs: timeoutMs, signal: AbortSignal.timeout(timeoutMs), retries: 0,
      refreshGhAuthImpl: async () => ({ reminted: false }), log: null,
    });
    const { total_count: total, workflow_runs: runs } = JSON.parse(stdout);
    if (!Array.isArray(runs) || !Number.isSafeInteger(total) || total < runs.length
      || runs.some(run => run?.head_sha !== headSha || !run.event || !Number.isSafeInteger(run.id))) return null;

    // A run can refer to the PR even for workflow_dispatch. Event type and
    // exact head/PR association are independent evidence.
    const prRuns = runs.filter(run => run.event === 'pull_request');
    // Ambiguous associations cannot justify trusting an older matched run.
    if (prRuns.some(run => !Array.isArray(run.pull_requests) || !run.pull_requests.length
      || run.pull_requests.some(pr => !Number.isSafeInteger(pr?.number)))) return null;
    const matchingRuns = prRuns.filter(run => run.pull_requests.some(pr => pr.number === prNumber));
    // Re-runs update older runs in place without moving their listing order.
    const run = matchingRuns.find(run => ACTIVE_RUN_STATES.has(run.status)) || matchingRuns[0];
    if (run) {
      if (ACTIVE_RUN_STATES.has(run.status)) return { reason: 'ci-pr-workflow-pending', runId: run.id };
      if (run.status !== 'completed' || !run.conclusion) return null;
      return {
        reason: run.conclusion === 'success' ? 'ci-pr-checks-not-reported' : 'ci-pr-workflow-unsuccessful',
        runId: run.id,
      };
    }
    // Partial pages cannot prove absence.
    if (total !== runs.length) return null;
    const manual = runs.find(run => run.event === 'workflow_dispatch' && run.status === 'completed'
      && run.conclusion === 'success');
    return { reason: 'ci-pr-workflow-not-observed', ...(manual ? { successfulManualRunId: manual.id } : {}) };
  } catch {
    // Budget deferral, denied reads and malformed data leave delivery unknown.
    return null;
  }
}

export async function observePullRequestCiDelivery({ repo, prNumber, headSha, execFileImpl, env }) {
  if (!/^[0-9a-f]{40}$/.test(headSha || '')) return null;
  const key = JSON.stringify([repo.toLowerCase(), prNumber, headSha]);
  const cached = observations.get(key);
  if (cached?.expiresAt > Date.now()) return cached.result;
  observations.delete(key);
  if (observations.size >= 512) observations.delete(observations.keys().next().value);
  // Share even an in-flight or unavailable read across watcher candidates.
  const result = readDelivery({ repo, prNumber, headSha, execFileImpl, env });
  observations.set(key, { result, expiresAt: Date.now() + RECHECK_MS });
  return result;
}
