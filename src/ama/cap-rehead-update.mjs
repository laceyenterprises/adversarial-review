import { hamCommitIdentityMatches, parseCommitTrailers } from './ham-provenance.mjs';

// Branch maintenance classifies the whole PR range, including when a builder
// pushed after the closer. This classification does not authorize merge.
export async function capReheadUpdateMode({ repo, prNumber, headSha, rootDir, get }) {
  if (!rootDir) throw new Error('Canonical runtime root is required for history classification');
  const pr = await get(`repos/${repo}/pulls/${prNumber}`);
  if (pr.head?.sha !== headSha || !/^[0-9a-f]{40}$/i.test(pr.base?.sha || '')) {
    throw new Error('Cannot classify PR commit history: live head or base unavailable');
  }
  const path = `repos/${repo}/compare/${pr.base.sha}...${headSha}`;
  const history = await (get.commitHistory ?? get)(path);
  if (!Array.isArray(history.commits) || history.commits.length !== history.total_commits
    || history.commits.some(commit => !/^[0-9a-f]{40}$/i.test(commit?.sha || '')
      || typeof commit?.commit?.message !== 'string')) {
    throw new Error('Cannot classify PR commit history: incomplete commit range');
  }
  return history.commits.some(commit => {
    const trailers = parseCommitTrailers(commit.commit.message);
    return /^hammer(?:-corp|-claude)?$/i.test(trailers['worker-class'] || '')
      || trailers['closed-by'] === 'hammer (adversarial-pipe-mode)' || hamCommitIdentityMatches(commit);
  }) ? 'squash' : 'merge-main';
}
