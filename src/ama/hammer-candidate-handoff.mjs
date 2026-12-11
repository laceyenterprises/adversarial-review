import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { remediationScopeStateDir } from '../remediation-scope.mjs';

// REDRIVECANDIDATE-01: a hammer stopped by validation-failed leaves its repairs
// as an unpublished local commit in a worker slot that is torn down. Keep that
// candidate as one git bundle under the AR state dir (which outlives the slot),
// keyed by repo, PR and PR head, so a re-driven hammer at the same head starts
// from it. The PR head never moves for an unpublished candidate, so that key is
// also the "head changed" test.
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const prDir = ({ env = process.env, rootDir, repo, prNumber }) => join(remediationScopeStateDir(env, rootDir),
  'hammer-candidates', createHash('sha256').update(`${String(repo).toLowerCase()}#${prNumber}`).digest('hex'));
const bundlePath = (target, headSha) => join(prDir(target), `${headSha}.bundle`);

export const hammerCandidateSaved = target => sha(target.headSha) && existsSync(bundlePath(target, target.headSha));

export function discardHammerCandidates(target) {
  rmSync(prDir(target), { recursive: true, force: true });
}

const pruneOtherHeads = (target, keep) => {
  let stale = 0;
  for (const name of readDir(prDir(target))) {
    if (name === `${keep}.bundle`) continue;
    rmSync(join(prDir(target), name), { recursive: true, force: true });
    stale += 1;
  }
  return stale;
};
const readDir = dir => { try { return readdirSync(dir); } catch { return []; } };

// `git` runs in the hammer worktree and returns stdout text; it throws on a
// nonzero exit. Never throws: a candidate that cannot be kept is only a log line.
export function saveHammerCandidate({ git, previousHead, localHead, ...target }) {
  try {
    if (!sha(previousHead) || !sha(localHead) || previousHead === localHead) return { saved: false, reason: 'no-candidate' };
    if (git(['rev-parse', '--verify', 'HEAD^{commit}']).trim() !== localHead) return { saved: false, reason: 'head-not-candidate' };
    try { git(['merge-base', '--is-ancestor', previousHead, localHead]); }
    catch { return { saved: false, reason: 'candidate-not-above-pr-head' }; }
    if (git(['rev-list', '--merges', '--count', `${previousHead}..${localHead}`]).trim() !== '0') {
      return { saved: false, reason: 'candidate-has-merges' };
    }
    pruneOtherHeads(target, previousHead);
    mkdirSync(prDir(target), { recursive: true, mode: 0o700 });
    const file = bundlePath(target, previousHead);
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      git(['bundle', 'create', tmp, 'HEAD', `^${previousHead}`]);
      renameSync(tmp, file);
    } finally { rmSync(tmp, { force: true }); }
    return { saved: true, file };
  } catch (error) {
    return { saved: false, reason: `save-failed: ${String(error.message).split('\n')[0].slice(0, 120)}` };
  }
}

// Start a re-driven hammer from the saved candidate. Fails closed to a fresh
// start: any unreadable, stale or non-fast-forward candidate is left unapplied.
export function applyHammerCandidate({ git, headSha, ...target }) {
  const file = bundlePath(target, headSha);
  const moved = pruneOtherHeads(target, headSha) > 0;
  if (!existsSync(file)) return { applied: false, reason: moved ? 'pr-head-moved' : null };
  try {
    const current = git(['rev-parse', '--verify', 'HEAD^{commit}']).trim();
    const tip = git(['bundle', 'list-heads', file]).trim().split(/\s+/)[0];
    if (sha(tip) && current === tip) return { applied: true, candidate: tip };
    if (current !== headSha) return { applied: false, reason: 'worktree-not-at-pr-head' };
    if (git(['status', '--porcelain']).trim()) return { applied: false, reason: 'worktree-dirty' };
    git(['bundle', 'verify', file]);
    git(['fetch', '--no-tags', '--no-recurse-submodules', file, 'HEAD']);
    const candidate = git(['rev-parse', '--verify', 'FETCH_HEAD^{commit}']).trim();
    if (candidate !== tip) throw new Error('bundle tip mismatch');
    git(['merge-base', '--is-ancestor', headSha, candidate]);
    git(['merge', '--ff-only', '--quiet', candidate]);
    return { applied: true, candidate };
  } catch (error) {
    rmSync(file, { force: true });
    return { applied: false, reason: `candidate-unreadable: ${String(error.message).split('\n')[0].slice(0, 120)}` };
  }
}
