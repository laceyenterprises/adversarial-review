import { isDeepStrictEqual } from 'node:util';
import {
  hammerAttestationChain, hammerProvenanceEdge, readHammerProvenanceComments,
} from './hammer-head-validation.mjs';
import { HAM_PUSHED_ATTESTATION_MARKER } from './hammer-pushed-attestation.mjs';
import { hamCommitIdentityMatches } from './ham-provenance.mjs';

const sha = /^[0-9a-f]{40}$/;
const MAX_COMMITS = 32;
const MAX_EDGES = 8;

function linear(commits, base, tip) {
  return sha.test(base || '') && commits.length > 0 && commits.at(-1)?.sha === tip
    && new Set([base, ...commits.map(commit => commit?.sha)]).size === commits.length + 1
    && commits.every((commit, i) => sha.test(commit?.sha || '') && commit.parents?.length === 1
      && commit.parents[0]?.sha === (i ? commits[i - 1].sha : base));
}

function sameAuthor(before, after) {
  const { name, email, date } = before.commit?.author || {};
  const replay = after.commit?.author;
  return [name, email, date].every(value => typeof value === 'string' && value.length)
    && name === replay?.name && email === replay.email && date === replay.date
    && (before.author?.login ?? null) === (after.author?.login ?? null);
}

// App publication edges establish custody. The immutable parent/tree reads
// independently establish which commit, if any, replays the trusted launch.
export async function provePrimaryChangeLaunchRebase({
  repo, prNumber, launchHead, history, read, readCommitHistory, metadata, exactFileChanges,
}) {
  const base = history.merge_base_commit?.sha;
  if (!sha.test(base || '') || !exactFileChanges) return -1;
  const comments = await readHammerProvenanceComments(page =>
    read(`repos/${repo}/issues/${prNumber}/comments?per_page=100&page=${page}`));
  if (!Array.isArray(comments)) return -1;

  const positions = new Map(history.commits.slice(0, MAX_COMMITS).map((commit, i) => [commit.sha, i]));
  const edges = new Map();
  for (const comment of comments) {
    const edge = hammerProvenanceEdge(comment);
    if (edge && !edge.validated && comment.body.includes(HAM_PUSHED_ATTESTATION_MARKER)
      && sha.test(edge.base) && positions.has(edge.head) && edge.base !== edge.head) {
      edges.set(`${edge.base}:${edge.head}`, edge);
    }
  }
  if (edges.size > MAX_EDGES) return -1;

  let provenIndex = -1;
  for (const edge of edges.values()) {
    if (edge.base !== launchHead && !hammerAttestationChain(comments, launchHead, edge.base)) continue;
    const replayed = history.commits.slice(0, positions.get(edge.head) + 1);
    if (!linear(replayed, base, edge.head)) continue;
    const path = `repos/${repo}/compare/${base}...${edge.base}`;
    const comparison = await metadata(path);
    const fork = comparison.merge_base_commit?.sha;
    if (comparison.status !== 'diverged' || comparison.total_commits !== replayed.length || !sha.test(fork || '')) continue;
    const original = await readCommitHistory(path);
    if (original.status !== comparison.status || original.total_commits !== comparison.total_commits
      || original.merge_base_commit?.sha !== fork || !Array.isArray(original.commits)
      || original.commits.length !== replayed.length || !linear(original.commits, fork, edge.base)) continue;
    const index = original.commits.findIndex(commit => commit.sha === launchHead);
    if (index < 0) continue;
    const ancestry = await metadata(`repos/${repo}/compare/${fork}...${base}`);
    if (ancestry.status !== 'ahead' || ancestry.merge_base_commit?.sha !== fork) continue;

    let matched = true;
    for (const [i, before] of original.commits.entries()) {
      const after = replayed[i];
      if (!sameAuthor(before, after) || before.commit?.message !== after.commit.message
        || (i > index && hamCommitIdentityMatches(after) !== hamCommitIdentityMatches(before))) {
        matched = false;
        break;
      }
      const oldChanges = await exactFileChanges(repo, before.parents[0].sha, before.sha);
      const newChanges = await exactFileChanges(repo, after.parents[0].sha, after.sha);
      if (!Array.isArray(oldChanges) || !isDeepStrictEqual(oldChanges, newChanges)) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;
    if (provenIndex >= 0 && provenIndex !== index) return -1;
    provenIndex = index;
  }
  return provenIndex;
}
