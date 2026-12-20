import { isPublicHygieneRepo } from '../public-hygiene.mjs';
import { filterGitHubBody } from '../github-outbound-body.mjs';
import { RATE_LIMIT_LOCK_TIMEOUT } from '../rate-limit-throttle.mjs';
// Child-process messages can embed the complete stderr (including repeated
// finding text). Keep only the first line of each diagnostic, with a fixed cap.
// Never walk .error/.cause/.output or serialize the child error graph.
export function hammerPublicationFailureReason(error) {
  const line = value => String(value || '').split(/\r?\n/, 1)[0];
  const parts = [...new Set([typeof error === 'string' ? line(error) : '',
    line(error?.code), line(error?.message), line(error?.stderr)].filter(Boolean))];
  const reason = parts.join(': ') || 'publication failed';
  return reason.length > 512 ? `${reason.slice(0, 496)} ... [truncated]` : reason;
}

export function hammerPublicationFailureOutcome(error) {
  if (error?.gitCredentialRefreshFailed) return 'git-credential-refresh-failed';
  if (error?.phaseOutcome && error.phaseOutcome !== 'source-publication-refused') return error.phaseOutcome;
  return error?.code === RATE_LIMIT_LOCK_TIMEOUT
    ? 'source-publication-rate-limit-lock-timeout' : 'source-publication-refused';
}

// Only a pre-mutation incompatibility can authorize trying another transport.
export const isHammerApiChange = ({ oldMode, mode }) =>
  (!oldMode || oldMode === '100644') && (!mode || mode === '100644');

export async function publishHammerTree({ repo, branch, expectedHead, localTree, message, changes, api, isPublic = isPublicHygieneRepo }) {
  // The API selects both identities server-side. Use the checked Git route.
  if (isPublic(repo)) return { route: 'git-fallback' };
  message = filterGitHubBody(message, { repo, reviewerHeadSha: expectedHead });
  let publishedHead;
  try {
    const additions = [], deletions = [];
    for (const change of changes) {
      if (!isHammerApiChange(change)) return { route: 'git-fallback' };
      if (change.mode) additions.push({ path: change.path, contents: change.contents });
      else deletions.push({ path: change.path });
    }
    if (!changes.length) return { route: 'git-fallback' };
    const result = await api('graphql', { query: 'mutation($input:CreateCommitOnBranchInput!){createCommitOnBranch(input:$input){commit{oid}}}',
      variables: { input: { branch: { repositoryNameWithOwner: repo, branchName: branch }, expectedHeadOid: expectedHead,
        message: { headline: message.split('\n')[0], body: message.split('\n').slice(1).join('\n') },
        fileChanges: { additions, deletions } } } });
    const head = result?.data?.createCommitOnBranch?.commit?.oid;
    if (!/^[a-f0-9]{40}$/.test(head || '') || result.errors?.length) throw new Error('API commit creation failed');
    publishedHead = head;
    const commit = await api(`repos/${repo}/commits/${head}`);
    if (commit?.commit?.tree?.sha !== localTree) throw new Error('published tree mismatch');
    return { route: 'published', head, tree: localTree };
  } catch (error) {
    let phaseOutcome = hammerPublicationFailureOutcome(error);
    if (publishedHead && phaseOutcome === 'source-publication-rate-limit-lock-timeout') {
      phaseOutcome = 'source-publication-refused';
    }
    // A rejected expectedHeadOid is a world-side race. Re-read rather than
    // trusting transport-specific error text. A known created commit must keep
    // its verification failure and custody; never adopt a foreign tip as ours.
    if (!publishedHead) {
      // Recording runs after gh returns. The mutation may already have landed.
      if (error?.code === RATE_LIMIT_LOCK_TIMEOUT && error.rateLimitBridgeAction === 'record') {
        phaseOutcome = 'source-publication-refused';
      }
      try {
        const live = await api(`repos/${repo}/branches/${encodeURIComponent(branch)}`);
        const head = live?.commit?.sha;
        if (/^[a-f0-9]{40}$/.test(head || '') && head !== expectedHead) phaseOutcome = 'head-changed';
      } catch { /* Unavailable evidence retains the original refusal. */ }
    }
    return { route: 'refused', phaseOutcome, reason: hammerPublicationFailureReason(error),
      // A moved ref alone cannot prove a timed-out mutation had no effect.
      mutationUncertain: true, observedHead: publishedHead };
  }
}
