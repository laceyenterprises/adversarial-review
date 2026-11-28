// Strict queue derivation. patch-id normalizes whitespace and treats order as a
// multiset in rebase-authority; neither is publication evidence for this port.
import { proveReviewedRebase } from '../ama/reviewed-rebase.mjs';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';

export const QUEUE_REBASE_PROOF = 'queue-ordered-binary-v1';
export const isQueueSha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
export async function proveQueueRebase({ oldHead, candidate, exactBase, git, publicIdentity }) {
  let unavailable;
  const execute = git;
  git = async args => {
    try { return await execute(args); }
    catch (failure) {
      if (failure?.reason !== 'git-command-refused') unavailable = failure;
      throw failure;
    }
  };
  try {
    if (![oldHead, candidate, exactBase].every(isQueueSha)) return null;
    const bases = (await git(['merge-base', '--all', oldHead, exactBase])).trim().split('\n');
    if (bases.length !== 1 || !isQueueSha(bases[0])) return null;
    const fork = bases[0];
    const list = async (bottom, tip) => {
      const lines = (await git(['rev-list', '--parents', '--reverse', '--topo-order', '--max-count=257', `${bottom}..${tip}`])).trim().split('\n').filter(Boolean);
      if (!lines.length || lines.length > 256) throw new Error('unsupported-series');
      let parent = bottom;
      const commits = [];
      for (const line of lines) {
        const [sha, p, extra] = line.split(' ');
        if (!isQueueSha(sha) || p !== parent || extra) throw new Error('unsupported-topology');
        // Empty commits cannot silently disappear or be manufactured by rebase.
        const patch = await strictGit(['diff', `${sha}^`, sha]);
        if (!patch.length) throw new Error('empty-commit');
        const raw = await git(['cat-file', 'commit', sha]);
        commits.push({ sha, raw }); parent = sha;
      }
      return commits;
    };
    // Pin diff presentation and submodule handling instead of inheriting user
    // config. --binary is lossless; no textconv, rename heuristic or exclusion.
    const strictGit = args => args[0] === 'diff' ? git(['diff', '--no-color', '--no-ext-diff', '--no-textconv',
      '--no-renames', '--binary', '--full-index', '--ignore-submodules=none', '--no-relative',
      '--src-prefix=a/', '--dst-prefix=b/', '--unified=3', '--diff-algorithm=myers', ...args.slice(1), '--', ':(top)']) : git(args);
    const original = await list(fork, oldHead);
    if (oldHead === candidate) {
      if (fork !== exactBase) return null;
      return { kind: QUEUE_REBASE_PROOF, noop: true, oldHead, candidate, exactBase, fork, sourceCommits: original,
        digest: digest(original) };
    }
    if ((await git(['merge-base', '--all', candidate, exactBase])).trim() !== exactBase) return null;
    const replay = await list(exactBase, candidate);
    // Messages (including trailers) survive verbatim. Public replays bind
    // both identity headers to the configured bot. Otherwise the original
    // author header survives verbatim. Signatures belong to the original SHA.
    const message = raw => raw.slice(raw.indexOf('\n\n') + 2);
    const author = raw => raw.match(/^author (.*)$/m)?.[1];
    const expected = publicIdentity && `${publicIdentity.name} <${publicIdentity.email}>`;
    const validReplayIdentity = (before, after) => {
      if (!expected) return author(before) === author(after);
      const headers = after.slice(0, after.indexOf('\n\n'));
      const names = [...headers.matchAll(/^(author|committer) (.+) -?\d+ [+-]\d{4}$/gm)];
      return names.length === 2 && names[0][1] === 'author' && names[1][1] === 'committer'
        && names.every(match => match[2] === expected);
    };
    if (original.length !== replay.length || original.some((c, i) => message(c.raw) !== message(replay[i].raw)
      || !validReplayIdentity(c.raw, replay[i].raw))) return null;
    // Reuse the existing complete ordered proof, with no generated exceptions.
    const proof = await proveReviewedRebase({ reviewedHead: oldHead, head: candidate, base: exactBase,
      git: args => args[0] === 'diff' ? strictGit(['diff', ...args.slice(1).filter(a => a !== '--' && a !== ':(top)')]) : git(args) });
    if (unavailable) throw unavailable;
    if (!proof || proof.rebaseBase !== exactBase || proof.fork !== fork) return null;
    return { kind: QUEUE_REBASE_PROOF, noop: false, oldHead, candidate, exactBase, fork,
      sourceCommits: original, replayedCommits: replay.map(c => c.sha), digest: digest(proof) };
  } catch { if (unavailable) throw unavailable; return null; }
}
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Recompute every persisted hop; a later proof alone does not link the receipt.
export async function verifyQueueDerivation({ entry, git, deadline }) {
  const prior = entry.rebase?.priorDerivations ?? [];
  if (!Array.isArray(prior) || prior.length > 256) return false;
  let head = entry.head;
  for (const hop of [...prior, entry]) {
    if (hop.expectedOldHead !== head || hop.proof?.oldHead !== head
      || hop.proof?.candidate !== hop.candidate || hop.proof?.exactBase !== hop.exactBase) return false;
    const proof = await git.verify({ entry: { ...entry, ...hop }, deadline });
    if (!proof || !isDeepStrictEqual(proof, hop.proof)) return false;
    head = hop.candidate;
  }
  return true;
}
