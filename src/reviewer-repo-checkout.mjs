import { withTransientGitRetries } from './reviewer-git-retries.mjs';
import { execFile } from 'node:child_process';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { githubTokenForTarget } from './github-owner-token.mjs';
import { reviewFetchAuth } from './review-fetch-auth.mjs';
import { readTenureReviewRange } from './pr-tenure.mjs';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const slug = '[a-z0-9_-][a-z0-9._-]*';
const repoPattern = new RegExp(`^${slug}/${slug}$`, 'i');
const originPattern = /^(?:https:\/\/(?:[^/@\\\s?#]+@)?github\.com\/|ssh:\/\/(?:git@)?github\.com\/|git@github\.com:)([^/]+\/[^/]+)\/*$/i;
const gitRepoOverride = /^GIT_(DIR|COMMON_DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|CONFIG(_COUNT|_PARAMETERS|_KEY_\d+|_VALUE_\d+)?)$/;

export function reviewerGitEnv(env = process.env) {
  const clean = { ...env, GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' };
  for (const key of Object.keys(clean)) {
    if (gitRepoOverride.test(key)) delete clean[key];
  }
  return clean;
}

// The candidate's name locates it. Its worktree root and origin establish
// identity. This rule applies to every target regardless of visibility.
function githubOriginRepo(origin) {
  const path = originPattern.exec(origin)?.[1].replace(/\.git$/i, '');
  return path && repoPattern.test(path) ? path.toLowerCase() : null;
}

// Agent OS keeps a verified clone of every registered repository at
// <HQ_ROOT>/repos/<registered-name>, with the registration record beside it in
// .hq/registration.json (the same inventory `hq repo list` reads). The record's
// url, not the flat directory name, says which GitHub repository it is. The
// origin identity check below still gates every candidate this returns.
function registeredCloneCandidates(target, env) {
  const hqRoot = env.HQ_ROOT;
  if (!hqRoot || !isAbsolute(hqRoot)) return [];
  const reposDir = join(hqRoot, 'repos');
  try {
    return readdirSync(reposDir).sort().flatMap((name) => {
      try {
        const { url } = JSON.parse(readFileSync(join(reposDir, name, '.hq', 'registration.json'), 'utf8'));
        return typeof url === 'string' && githubOriginRepo(url.trim()) === target ? [join(reposDir, name)] : [];
      } catch { return []; }
    });
  } catch { return []; }
}

export async function resolveRepoCheckoutDir({
  repo, rootDir, env = process.env, execFileImpl = execFileAsync, onUnavailable,
}) {
  const slugPath = String(repo || '').trim();
  if (!repoPattern.test(slugPath)) return null;
  const target = slugPath.toLowerCase();
  const cloneRoot = env.ADVERSARIAL_REVIEWER_CLONE_ROOT;
  const deployCandidates = [rootDir, join(rootDir, '..', '..')];
  const registeredCandidates = registeredCloneCandidates(target, env);
  const cloneCandidates = [...registeredCandidates];
  if (cloneRoot && isAbsolute(cloneRoot)) {
    cloneCandidates.push(join(cloneRoot, slugPath));
    if (slugPath !== target) cloneCandidates.push(join(cloneRoot, target));
  }
  let cause = 'no-checkout';
  // Order: the service checkout and superproject are the code actually
  // deployed; the registration is a recorded, per-repository statement of where
  // the verified clone lives; the clone root is an operator-wide directory
  // convention, so a specific record outranks it.
  for (const candidate of [...deployCandidates, ...cloneCandidates]) {
    try {
      const cwd = realpathSync.native(candidate);
      const git = async (...args) => (await execFileImpl('git', args, {
        cwd, env: reviewerGitEnv(env), timeout: 5_000,
      })).stdout.trim();
      if (realpathSync.native(await git('rev-parse', '--show-toplevel')) !== cwd) continue;
      // Check both the configured origin and Git's effective fetch URL.
      // Neither URL is returned, logged, or used as a fetch argument.
      const configuredOrigin = await git('config', '--get-all', 'remote.origin.url').catch(() => '');
      const effectiveOrigin = await git('remote', 'get-url', 'origin').catch(() => '');
      // Fetch uses the first configured URL; secondary URLs never become
      // fetch arguments or alternate identities here.
      const configured = githubOriginRepo(configuredOrigin.split(/\r?\n/, 1)[0]);
      const effective = githubOriginRepo(effectiveOrigin);
      if (configured === target && effective === target) return cwd;
      // Service worktrees without an origin are expected in some installs.
      // A configured clone or a malformed nonempty origin is actionable.
      if (cloneCandidates.includes(candidate) || ((configuredOrigin || effectiveOrigin) && (!configured || !effective))) {
        cause = 'origin-unverified';
      }
    } catch { /* Missing or unverified checkout. */ }
  }
  onUnavailable?.(cause);
  return null;
}

export async function materializeReviewerHead(checkoutDir, headSha, execFileImpl = execFileAsync, env = process.env, log = console, shallow = false, { repo, selectToken } = {}) {
  if (!checkoutDir || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(headSha || '')) return false;
  const gitEnv = reviewerGitEnv(env);
  const git = (args, childEnv = gitEnv) => execFileImpl('git', ['--no-replace-objects', ...args], {
    cwd: checkoutDir, env: childEnv, timeout: 30_000,
  });
  const hasCommit = async () => {
    try {
      const { stdout } = await git(['rev-parse', '--verify', '--quiet', `${headSha}^{commit}`]);
      return stdout.trim() === headSha.toLowerCase();
    } catch { return false; }
  };
  if (await hasCommit()) return true;
  try {
    const auth = await reviewFetchAuth({ repo, env, gitEnv, selectToken });
    await withTransientGitRetries(
      () => git(['fetch', '--no-auto-maintenance', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', '--refmap=', ...(shallow ? ['--depth=1'] : []), auth?.remote || 'origin', headSha], auth?.env),
      'git fetch reviewer head',
    );
  } catch {
    log.warn('[reviewer] diff-only cause=head-fetch-failed (bounded retries exhausted or permanent failure)');
    return false;
  }
  return hasCommit();
}

export async function fetchPostFixReviewDiff({ repo, checkoutDir, previousHead, headSha, baseSha, execFileImpl = execFileAsync, env = process.env }) {
  const git = async (cwd, options, ...args) => (await execFileImpl('git', ['--no-replace-objects', ...args], {
    cwd, env: reviewerGitEnv(options), timeout: 30_000, maxBuffer: 32 * 1024 * 1024,
  })).stdout;
  const read = async (cwd, options, shallow = false) => {
    const materialize = sha => materializeReviewerHead(cwd, sha, execFileImpl, options, console, shallow, { repo: shallow ? undefined : repo });
    if (!await materialize(headSha) || !await materialize(previousHead) || !await materialize(baseSha)) return null;
    const previousBase = (await git(cwd, options, 'merge-base', previousHead, baseSha)).trim();
    const currentBase = (await git(cwd, options, 'merge-base', headSha, baseSha)).trim();
    if (previousBase !== currentBase) throw new Error('Post-fix review base changed between heads');
    return git(cwd, options, 'diff', '--no-ext-diff', '--no-textconv', '--no-color',
      '--src-prefix=a/', '--dst-prefix=b/', previousHead, headSha, '--');
  };
  const local = await read(checkoutDir, env);
  if (local !== null) return local;
  if (!repoPattern.test(repo || '')) throw new Error('Post-fix review repository is invalid');
  const token = await githubTokenForTarget({ token: env.GH_TOKEN || env.GITHUB_TOKEN, env, target: repo });
  const cwd = await mkdtemp(join(tmpdir(), 'review-delta-'));
  try {
    const options = { ...env, GH_TOKEN: token, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
    await git(cwd, options, 'init', '--bare', '--template=');
    await git(cwd, options, 'config', 'credential.helper', '!gh auth git-credential');
    await git(cwd, options, 'remote', 'add', 'origin', `https://github.com/${repo}.git`);
    const diff = await read(cwd, options, true);
    if (diff !== null) return diff;
    throw new Error('Post-fix review requires both recorded commits');
  } finally { await rm(cwd, { recursive: true, force: true }); }
}

export async function fetchReviewerDiffInput({
  rootDir, repo, prNumber, headSha, baseSha, checkoutDir, fetchPRDiffImpl,
}) {
  let range = null;
  try {
    range = readTenureReviewRange({ rootDir, repo, prNumber, headSha });
  } catch (err) {
    if (err?.budgetDeferred) throw err;
    console.warn(`[reviewer] tenure remediation range unavailable: ${err.code || 'read-failed'}`);
  }
  if (range?.delta) {
    try {
      return { range, diff: await fetchPostFixReviewDiff({ repo, checkoutDir, ...range, baseSha }) };
    } catch (err) {
      if (err?.budgetDeferred) throw err;
      console.warn(`[reviewer] post-fix delta unavailable for ${repo}#${prNumber}: ${err.code || 'read-failed'}`);
      range = null;
    }
  }
  return { range, diff: (await fetchPRDiffImpl(repo, prNumber, headSha)).toString('utf8') };
}
