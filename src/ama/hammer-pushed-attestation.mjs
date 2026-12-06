import { hammerProvenanceEdge } from './hammer-head-validation.mjs';
import { filterGitHubBody } from '../github-outbound-body.mjs';
import { formatScopeAdmissions } from '../remediation-scope.mjs';
import { defangUntrustedMarkdown } from '../adapters/comms/github-pr-comments/pr-comments.mjs';

export const HAM_PUSHED_ATTESTATION_MARKER = '<!-- hq:ham-pushed-head -->';

// Publication provenance is independent of CI and the merge lease. The caller
// supplies only the exact successful push result, never a later branch tip.
export async function publishPushedHammerAttestation({ repo, prNumber, baseHead, pushedHead, scopeAdmissions, excludedProtectedPaths, scopeOnly, api }) {
  if (![baseHead, pushedHead].every(value => /^[a-f0-9]{40}$/.test(value || '')))
    throw new Error('invalid pushed hammer edge');
  if (baseHead === pushedHead) return { published: false, reason: 'unchanged' };
  const marker = scopeOnly ? `<!-- hq:ham-remediation-scope:${pushedHead} -->` : HAM_PUSHED_ATTESTATION_MARKER;
  const disclosure = formatScopeAdmissions(scopeAdmissions);
  const followUps = Array.isArray(excludedProtectedPaths)
    ? excludedProtectedPaths.filter(path => typeof path === 'string')
      .map(path => `- ${defangUntrustedMarkdown(JSON.stringify(path))} — protected path excluded from remediation`) : [];
  if (scopeOnly && !(disclosure.length || followUps.length)) return { published: false, reason: 'no-scope-admissions' };
  const provenance = 'Hammer publication provenance; CI not validated. Exact-head checks are still required before merge.\n'
    + `HAM-Base-Head: ${baseHead}\nHAM-Pushed-Head: ${pushedHead}\nHAM-CI-Validated: false\n`;
  const body = filterGitHubBody(`${marker}\n${scopeOnly ? `Hammer remediation published at ${pushedHead}.\n` : provenance}`
    + (disclosure.length ? `\nRemediation scope admissions\n\n${disclosure.join('\n')}\n` : '')
    + (followUps.length ? `\n## Follow-ups\n\n${followUps.join('\n')}\n` : ''),
  { repo, reviewerHeadSha: pushedHead });
  const identity = await api('graphql', { query: '{ viewer { login } }' });
  if (!hammerProvenanceEdge({ author: identity?.data?.viewer?.login, body: scopeOnly ? provenance : body }))
    throw new Error('pushed hammer edge requires the entitled hammer App');
  const path = `repos/${repo}/issues/${prNumber}/comments`;
  for (let page = 1; ; page++) {
    const comments = await api(`${path}?per_page=100&page=${page}`);
    if (!Array.isArray(comments)) throw new Error('invalid hammer comment page');
    const existing = comments.find(comment => {
      if (scopeOnly) return comment.user?.login === identity.data.viewer.login && comment.body?.includes(marker);
      const edge = hammerProvenanceEdge(comment);
      return edge?.base === baseHead && edge.head === pushedHead
        && String(comment.body || '').includes(HAM_PUSHED_ATTESTATION_MARKER);
    });
    if (existing) return { published: true, duplicate: true, commentId: existing.id };
    if (comments.length < 100) break;
  }
  const comment = await api(path, { body });
  return { published: true, commentId: comment.id };
}
