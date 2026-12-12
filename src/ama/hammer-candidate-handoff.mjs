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
function validTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const { repo, prNumber } = target;
  return typeof repo === 'string' && repo.trim().length > 0
    && (typeof prNumber === 'number' || (typeof prNumber === 'string' && /^[1-9]\d*$/.test(prNumber)))
    && Number.isSafeInteger(Number(prNumber)) && Number(prNumber) > 0;
}
const prDir = ({ env = process.env, rootDir, repo, prNumber }) => join(remediationScopeStateDir(env, rootDir),
  'hammer-candidates', createHash('sha256').update(`${repo.trim().toLowerCase()}#${prNumber}`).digest('hex'));
const bundlePath = (target, headSha) => join(prDir(target), `${headSha}.bundle`);

export function hammerCandidateDiagnostic(error) {
  const detail = String(error?.stderr ?? '').trim() || String(error?.message ?? error);
  const diagnostic = detail.split(/\r?\n/).map(line => line.trim()).filter(Boolean).join(' | ');
  // Git can put a long bundle path before the explanation on the same line.
  return diagnostic.length > 240 ? `${diagnostic.slice(0, 118)} … ${diagnostic.slice(-119)}` : diagnostic;
}

export const hammerCandidateSaved = target => validTarget(target)
  && sha(target.headSha) && existsSync(bundlePath(target, target.headSha));

export function discardHammerCandidates(target) {
  if (validTarget(target)) rmSync(prDir(target), { recursive: true, force: true });
}

const pruneOtherHeads = (target, keep) => {
  let stale = 0;
  for (const name of readDir(prDir(target))) {
    if (name === `${keep}.bundle`) continue;
    rmSync(join(prDir(target), name), { recursive: true, force: true });
    if (/^[a-f0-9]{40}\.bundle$/.test(name)) stale += 1;
  }
  return stale;
};
const readDir = dir => { try { return readdirSync(dir); } catch { return []; } };

// `git` runs in the hammer worktree and returns stdout text; it throws on a
// nonzero exit. Never throws: a candidate that cannot be kept is only a log line.
export function saveHammerCandidate({ git, previousHead, localHead, ...target }) {
  if (!validTarget(target)) return { saved: false, reason: 'missing-target' };
  try {
    if (!sha(previousHead) || !sha(localHead) || previousHead === localHead) return { saved: false, reason: 'no-candidate' };
    if (git(['rev-parse', '--verify', 'HEAD^{commit}']).trim() !== localHead) return { saved: false, reason: 'head-not-candidate' };
    try { git(['merge-base', '--is-ancestor', previousHead, localHead]); }
    catch (error) {
      if (error.status !== 1 || error.signal || error.killed) throw error;
      return { saved: false, reason: 'candidate-not-above-pr-head' };
    }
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
    return { saved: false, reason: `save-failed: ${hammerCandidateDiagnostic(error)}` };
  }
}

// Start a re-driven hammer from the saved candidate. Fails closed to a fresh
// start: any unreadable, stale or non-fast-forward candidate is left unapplied.
export function applyHammerCandidate({ git, headSha, ...target }) {
  if (!validTarget(target)) return { applied: false, reason: null };
  if (!sha(headSha)) return { applied: false, reason: 'invalid-head' };
  const file = bundlePath(target, headSha);
  const moved = pruneOtherHeads(target, headSha) > 0;
  if (!existsSync(file)) return { applied: false, reason: moved ? 'pr-head-moved' : null };
  try {
    const current = git(['rev-parse', '--verify', 'HEAD^{commit}']).trim();
    if (current === headSha && git(['status', '--porcelain']).trim()) {
      return { applied: false, reason: 'worktree-dirty' };
    }
    let candidate;
    try {
      const tip = git(['bundle', 'list-heads', file]).trim().split(/\s+/)[0];
      if (sha(tip) && current === tip) return { applied: true, candidate: tip };
      if (current !== headSha) return { applied: false, reason: 'worktree-not-at-pr-head' };
      git(['bundle', 'verify', file]);
      git(['fetch', '--no-tags', '--no-recurse-submodules', file, 'HEAD']);
      candidate = git(['rev-parse', '--verify', 'FETCH_HEAD^{commit}']).trim();
      if (candidate !== tip) throw new Error('bundle tip mismatch');
      git(['merge-base', '--is-ancestor', headSha, candidate]);
    } catch (error) {
      rmSync(file, { force: true });
      return { applied: false, reason: `candidate-unreadable: ${hammerCandidateDiagnostic(error)}` };
    }
    git(['merge', '--ff-only', '--quiet', candidate]);
    return { applied: true, candidate };
  } catch (error) {
    return { applied: false, reason: `worktree-error: ${hammerCandidateDiagnostic(error)}` };
  }
}
