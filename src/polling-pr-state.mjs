import { buildEtagCallKey, getCachedEtag } from './etag-cache.mjs';
import { fetchConditionalRestPage } from './conditional-request.mjs';

const prHeadRequest = (repo, prNumber) => {
  const [owner, name] = repo.split('/');
  return { repo, prNumber, category: 'pr_head_state', endpoint: 'GET /repos/{owner}/{repo}/pulls/{pull_number}',
    params: { owner, repo: name, pull_number: prNumber } };
};

// Report-only consumers may name the last watcher-observed head.
export function readObservedOpenPrHead(rootDir, repo, prNumber) {
  const pr = getCachedEtag(rootDir, buildEtagCallKey(prHeadRequest(repo, prNumber)))?.body;
  if (pr?.number === prNumber && pr.state === 'open' && !pr.merged_at && !pr.closed_at
    && pr.base?.repo?.full_name?.toLowerCase() === repo.toLowerCase() && /^[a-f0-9]{40}$/.test(pr.head?.sha || '')) {
    return pr.head.sha;
  }
  return null;
}

// Revalidate on every poll. Only an authenticated 304 permits reuse; a cached
// snapshot by itself never proves that a PR is still open or on the same head.
export async function fetchPollingPrState(octokit, rootDir, repo, prNumber) {
  const { data: pr, status, fromConditionalCache } = await fetchConditionalRestPage({
    rootDir, ...prHeadRequest(repo, prNumber),
    request: params => octokit.rest.pulls.get(params),
  });
  if (!pr?.head?.sha || !['open', 'closed'].includes(pr.state)) {
    throw new Error(`Incomplete polling state for ${repo}#${prNumber}`);
  }
  const baseRepo = pr.base?.repo?.full_name;
  const openHeadVerified = (status === 200 || (status === 304 && fromConditionalCache === true))
    && pr.number === prNumber
    && typeof baseRepo === 'string' && baseRepo.toLowerCase() === repo.toLowerCase()
    && pr.state === 'open' && pr.merged !== true && !pr.merged_at && !pr.closed_at;
  return {
    state: pr.merged_at ? 'MERGED' : pr.state.toUpperCase(),
    headRefOid: pr.head.sha, mergedAt: pr.merged_at || null,
    baseRefName: pr.base?.ref || null,
    closedAt: pr.closed_at || null, author: pr.user?.login ? { login: pr.user.login } : null,
    labels: pr.labels,
    openHeadVerified,
  };
}
