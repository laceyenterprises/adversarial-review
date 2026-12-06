import { activeHammerPublication, publicationRoot } from './ama/hammer-publication-ownership.mjs';
import { readPrTenure } from './pr-tenure.mjs';
import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';
import { exactHammerValidation } from './ama/hammer-head-validation.mjs';
import { execFile } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { execGhWithRetry, isTransientGhError } from './gh-cli.mjs';
import { withCloserGitHubBudget } from './rate-limit-throttle.mjs';
import { hamCommitIdentityMatches, isHamWorkerTicket, parseCommitTrailers } from './ama/ham-provenance.mjs';

const execFileAsync = promisify(execFile);
const checkoutInventories = new WeakMap();
// The inventory is a registry of checkout paths, not review state. A poll walks
// every PR over tens of seconds, so a 5 s window re-ran `hq repo list` (a shell
// wrapper that fans out to Python and git) for most PRs of one pass.
const CHECKOUT_INVENTORY_TTL_MS = 60_000;

// Commit objects are immutable per full SHA, so the identity read (local git or
// the gh commit API) is reusable across polls. The cache is opt-in: a caller
// that owns a process-lifetime store passes `commitCache`, and callers that do
// not (tests, one-shot CLIs) keep reading every time. Only a full 40-hex SHA is
// cached, since a ref name can move.
const IMMUTABLE_COMMIT_CACHE_MAX = 512;
// Linked logins and signature verification come from GitHub and can change
// without the SHA changing, so entries still expire.
const IMMUTABLE_COMMIT_CACHE_TTL_MS = 60 * 60_000;
const FULL_HEX_SHA_RE = /^[0-9a-f]{40}$/i;

export function createImmutableCommitCache() {
  return new Map();
}

async function readImmutableCommitOnce(cache, kind, key, sha, produce) {
  if (!cache || !FULL_HEX_SHA_RE.test(sha)) return produce();
  const cacheKey = `${kind}\0${key}\0${sha.toLowerCase()}`;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < IMMUTABLE_COMMIT_CACHE_TTL_MS) return structuredClone(hit.value);
  const value = await produce();
  // Only a successfully read commit is remembered; null/throw re-reads next poll.
  if (value) {
    cache.delete(cacheKey);
    if (cache.size >= IMMUTABLE_COMMIT_CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(cacheKey, { at: Date.now(), value: structuredClone(value) });
  }
  return value;
}

async function readCheckoutInventory(hqRoot, execFileImpl) {
  let cache = checkoutInventories.get(execFileImpl);
  if (!cache) { cache = new Map(); checkoutInventories.set(execFileImpl, cache); }
  const bin = process.env.HQ_BIN || 'hq';
  const key = JSON.stringify([bin, hqRoot]);
  const now = Date.now();
  const prior = cache.get(key);
  if (prior && now - prior.at < CHECKOUT_INVENTORY_TTL_MS) return prior.promise;
  const promise = execFileImpl(bin,
    ['repo', 'list', '--json', ...(hqRoot ? ['--root', hqRoot] : [])],
    {timeout: loadAwareTimeoutMs(5000), maxBuffer: 1024 * 1024})
    .then(({stdout}) => JSON.parse(stdout));
  const entry = {at: now, promise};
  cache.set(key, entry);
  try { return await promise; }
  catch (error) { if (cache.get(key) === entry) cache.delete(key); throw error; }
}

// Resolve OS-managed checkouts through their public owner inventory. Explicit
// app workspaces remain ordinary Git inputs; unavailable inventory uses the
// existing GitHub transport. Name-only inventory rows may resolve a registered
// repo under the inventory root, after identity and filesystem containment checks.
export async function resolveLocalRepoCheckout(repoPath, hqRoot, {execFileImpl = execFileAsync} = {}) {
  const raw = String(repoPath || '').trim();
  if (!raw) return null;
  if (isAbsolute(raw)) {
    try { return (await stat(raw)).isDirectory() ? raw : null; } catch { return null; }
  }
  try {
    const value = await readCheckoutInventory(hqRoot, execFileImpl);
    if (!Array.isArray(value.repos) || value.errors?.length) return null;
    const name = raw.split('/').pop();
    const rows = value.repos.filter(row => row.name === name);
    if (rows.length !== 1) return null;
    const row = rows[0];
    if (typeof row.checkoutPath === 'string' && isAbsolute(row.checkoutPath)) return row.checkoutPath;
    // A same-name repository from another owner is not this PR's checkout.
    const slug = String(row.url || '').replace(/^https:\/\/github\.com\//, '')
      .replace(/^git@github\.com:/, '').replace(/\.git\/?$/, '').replace(/\/$/, '');
    if (slug !== raw || !hqRoot || !isAbsolute(hqRoot) || !/^[A-Za-z0-9_.-]+$/.test(name) || name === '.' || name === '..') return null;
    const root = await realpath(join(hqRoot, 'repos'));
    const candidate = await realpath(join(root, name));
    const within = relative(root, candidate);
    if (!within || within === '..' || within.startsWith(`..${sep}`) || isAbsolute(within)) return null;
    return (await stat(candidate)).isDirectory() ? candidate : null;
  } catch { return null; }
}

const HEAD_CLOSER_SUPPRESSION_RETRY_BACKOFF_MS = [250, 1000];
const LOCAL_GIT_TIMEOUT_MS = 5000;
const LOCAL_GIT_MAX_BUFFER = 1024 * 1024 * 16;
const NON_RECURSIVE_FETCH_CONFIG = ['-c', 'fetch.recurseSubmodules=false'];
const FULL_SHA_RE = /\b[a-f0-9]{40}\b/gi;
const GIT_STDOUT_DIAGNOSTIC_RE = /^(warning|hint):\s/i;
const LOCAL_GIT_TRANSIENT_SYSTEM_CODES = new Set([
  'EAGAIN',
  'EBUSY',
  'ECONNRESET',
  'EIO',
  'EMFILE',
  'ENFILE',
  'ENOMEM',
  'ETIMEDOUT',
]);
function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isTransientLocalGitError(err) {
  const code = String(err?.code || '').toUpperCase();
  if (LOCAL_GIT_TRANSIENT_SYSTEM_CODES.has(code)) {
    return true;
  }
  if (err?.killed || err?.signal) return true;
  const detail = [
    err?.message,
    err?.stderr,
    err?.stdout,
  ].map((part) => String(part || '').toLowerCase()).filter(Boolean).join('\n');
  return /timed?\s*out|timeout|input\/output error|i\/o error|resource temporarily unavailable|temporarily unavailable|try again|too many open files|cannot allocate memory|connection reset|early eof|remote end hung up/.test(detail);
}

function isMissingLocalGitObjectError(err) {
  const detail = [
    err?.message,
    err?.stderr,
    err?.stdout,
  ].map((part) => String(part || '').toLowerCase()).filter(Boolean).join('\n');
  return /bad object|unknown revision|ambiguous argument|not a valid object name|needed a single revision|invalid object name|object .* not found|could not parse/.test(detail);
}

function extractIdentityHashes(identityOutput, expectedSha) {
  const hashes = String(identityOutput || '').match(FULL_SHA_RE) || [];
  if (hashes.length === 0) {
    throw new Error(`local git identity output did not contain commit hashes for ${String(expectedSha || '').slice(0, 12)}`);
  }
  return hashes.map((hash) => hash.toLowerCase());
}

function cleanGitCommitMessageOutput(output) {
  const lines = String(output || '').replace(/\n+$/, '').split('\n');
  while (lines.length > 0 && GIT_STDOUT_DIAGNOSTIC_RE.test(lines[0])) {
    lines.shift();
  }
  return lines.join('\n');
}

async function canMutateLocalCheckout(checkoutDir, { getuidImpl = process.getuid, statImpl = stat } = {}) {
  if (typeof getuidImpl !== 'function') return false;
  let callerUid;
  try {
    callerUid = getuidImpl();
  } catch {
    return false;
  }
  if (!Number.isInteger(callerUid)) return false;
  try {
    const checkoutStat = await statImpl(checkoutDir);
    return checkoutStat.uid === callerUid;
  } catch {
    return false;
  }
}

// Read the head commit from the LOCAL checkout instead of `gh api commits/<sha>`.
//
// The terminal-remediation closer commit carries its identity in the commit message
// (`Closed-By: hammer …` trailer) plus its parent + changed files — all of which live
// in local git. The remote `gh api commits` probe fails-closed in the watcher DAEMON
// context (no interactive gh auth), which silently starved the hammer stale-review-head
// resume for EVERY closer-advanced head (retain-loop-cap -> AWAIT_OPERATOR_ACTION,
// forcing operator hand-merges). Local git needs no gh auth, so it is robust in the
// daemon. Returns a commit shaped like the `gh api` payload (so
// `isTerminalCloserCommitIdentity` / `normalizeVerifiedCloserCommit` consume it
// unchanged), or `null` if the commit cannot be read locally (caller falls back to gh).
export async function fetchVerifiedCommitFromLocalGit({
  repoPath,
  prNumber,
  headSha,
  hqRoot = process.env.HQ_ROOT,
  execFileImpl = execFileAsync,
  logger = console,
  retryBackoffMs = HEAD_CLOSER_SUPPRESSION_RETRY_BACKOFF_MS,
  sleepImpl = sleepMs,
  getuidImpl = process.getuid,
  statImpl = stat,
  commitCache = null,
} = {}) {
  const sha = String(headSha || '').trim();
  if (!repoPath || !sha) return null;
  const checkoutDir = await resolveLocalRepoCheckout(repoPath, hqRoot, {execFileImpl});
  if (!checkoutDir) {
    // No local checkout for this repo (the daemon does not clone it, or hqRoot
    // is unset) — the caller falls back to gh. Debug-only: this is the expected
    // case, NOT the noisy "read failed" error that spammed the watcher log with
    // `git -C owner/name: No such file or directory`.
    logger?.debug?.(
      `[watcher] no local checkout for ${repoPath}#${prNumber}; deferring closer-commit read to gh`
    );
    return null;
  }
  const runGit = async (args) => {
    const retryDelays = Array.isArray(retryBackoffMs) ? retryBackoffMs : [];
    for (let attempt = 0; ; attempt += 1) {
      try {
        const { stdout } = await execFileImpl('git', ['-C', checkoutDir, ...args], {
          timeout: loadAwareTimeoutMs(LOCAL_GIT_TIMEOUT_MS),
          maxBuffer: LOCAL_GIT_MAX_BUFFER,
        });
        return String(stdout || '');
      } catch (err) {
        if (!isTransientLocalGitError(err) || attempt >= retryDelays.length) throw err;
        const delayMs = Math.max(0, Number(retryDelays[attempt]) || 0);
        logger?.debug?.(
          `[watcher] local git transient failure for ${repoPath}#${prNumber} ` +
            `head=${sha.slice(0, 12)}; retrying ${attempt + 1}/${retryDelays.length} ` +
            `after ${delayMs}ms: ${err?.message || err}`
        );
        if (delayMs > 0) await sleepImpl(delayMs);
      }
    }
  };
  const readCommit = async () => {
    // Two calls avoid any in-body separator hazard: an identity line (%H + %P are
    // all hex, whitespace-separated) then the raw body (%B, may contain newlines).
    // REBASETRAILER-01: the git author and committer emails ride after a NUL,
    // so a rebase that replays a closer commit can be told from the closer's own.
    const [hashOutput, authorEmail = null, committerEmail = null] =
      (await runGit(['show', '-s', '--format=%H %P%x00%ae%x00%ce', `${sha}^{commit}`])).split('\0');
    const identityParts = extractIdentityHashes(hashOutput, sha);
    const readSha = String(identityParts[0] || sha).trim();
    const parents = identityParts
      .slice(1)
      .map((parentSha) => String(parentSha || '').trim())
      .filter(Boolean);
    const message = cleanGitCommitMessageOutput(await runGit(['show', '-s', '--format=%B', `${sha}^{commit}`]));
    let files = [];
    try {
      const fileOut = await runGit(['diff-tree', '--no-commit-id', '--name-only', '-r', `${sha}^{commit}`]);
      files = fileOut.split('\n').map((line) => line.trim()).filter(Boolean);
    } catch {
      // changed-files is best-effort; identity comes from the trailer.
    }
    return {
      sha: readSha,
      message,
      commit: { message },
      committer: { login: null, email: gitEmail(committerEmail) },
      author: { login: null, email: gitEmail(authorEmail) },
      parents: parents.map((parentSha) => ({ sha: parentSha })),
      files: files.map((filename) => ({ filename })),
    };
  };
  const fetchMissingCommit = async () => {
    if (!await canMutateLocalCheckout(checkoutDir, { getuidImpl, statImpl })) {
      logger?.debug?.(
        `[watcher] local closer-commit fetch skipped for ${repoPath}#${prNumber} ` +
          `head=${sha.slice(0, 12)}; checkout ownership does not match caller`
      );
      return false;
    }
    const fetchPullRef = async (reason) => {
      const pr = String(prNumber || '').trim();
      if (!pr) return false;
      logger?.debug?.(
        `[watcher] local closer-commit sha fetch ${reason} for ${repoPath}#${prNumber} ` +
          `head=${sha.slice(0, 12)}; trying pull ref`
      );
      try {
        await runGit([
          ...NON_RECURSIVE_FETCH_CONFIG,
          'fetch',
          '--quiet',
          '--no-tags',
          'origin',
          `+refs/pull/${pr}/head:refs/remotes/origin/pr/${pr}`,
        ]);
        return true;
      } catch (pullRefFetchErr) {
        if (isTransientLocalGitError(pullRefFetchErr)) {
          logger?.debug?.(
            `[watcher] local closer-commit pull-ref fetch exhausted transient retries for ${repoPath}#${prNumber} ` +
              `head=${sha.slice(0, 12)}; deferring to gh: ${pullRefFetchErr?.message || pullRefFetchErr}`
          );
          return false;
        }
        logger?.debug?.(
          `[watcher] local closer-commit pull-ref fetch failed for ${repoPath}#${prNumber} ` +
            `head=${sha.slice(0, 12)}: ${pullRefFetchErr?.message || pullRefFetchErr}`
        );
        return false;
      }
    };
    try {
      await runGit([...NON_RECURSIVE_FETCH_CONFIG, 'fetch', '--quiet', '--no-tags', 'origin', sha]);
      return true;
    } catch (shaFetchErr) {
      if (isTransientLocalGitError(shaFetchErr)) {
        return await fetchPullRef(`exhausted transient retries: ${shaFetchErr?.message || shaFetchErr}`);
      }
      return await fetchPullRef(`failed: ${shaFetchErr?.message || shaFetchErr}`);
    }
  };
  return readImmutableCommitOnce(commitCache, 'local', checkoutDir, sha, async () => {
    try {
      return await readCommit();
    } catch (err) {
      if (isMissingLocalGitObjectError(err)) {
        const fetched = await fetchMissingCommit();
        if (fetched) {
          try {
            return await readCommit();
          } catch (retryErr) {
            logger?.debug?.(
              `[watcher] local closer-commit still unreadable after fetch for ${repoPath}#${prNumber} ` +
                `head=${sha.slice(0, 12)}; deferring to gh: ${retryErr?.message || retryErr}`
            );
            return null;
          }
        }
        logger?.debug?.(
          `[watcher] local closer-commit fetch unavailable for ${repoPath}#${prNumber} ` +
            `head=${sha.slice(0, 12)}; deferring to gh: ${err?.message || err}`
        );
        return null;
      }
      logger?.debug?.(
        `[watcher] local closer-commit unavailable for ${repoPath}#${prNumber} ` +
          `head=${sha.slice(0, 12)}; deferring to gh: ${err?.message || err}`
      );
      return null;
    }
  });
}

function normalizeIdentityPart(value) {
  return String(value || '').trim().toLowerCase();
}

function gitEmail(value) {
  return normalizeIdentityPart(String(value ?? '').split('\n')[0]) || null;
}

const TERMINAL_CLOSER_BOT_IDENTITIES = new Set([
  'hammer',
  'merge-agent-lacey',
  'the-hammer-lacey[bot]',
]);
const TERMINAL_CLOSER_LINKED_LOGINS = new Set([
  'merge-agent-lacey',
  'the-hammer-lacey[bot]',
]);
const NON_REVIEWABLE_HEAD_DELTA_REASONS = new Set([
  'closer-commit-trailer',
]);

function normalizeTrailerIdentity(value) {
  return normalizeIdentityPart(value).replace(/\s+\(.*$/, '');
}

function normalizeCommitTrailers(trailers) {
  if (!trailers || typeof trailers !== 'object') return {};
  if (!Array.isArray(trailers)) return trailers;
  const normalized = {};
  for (const trailer of trailers) {
    if (!trailer || typeof trailer !== 'object') continue;
    const key = trailer.key ?? trailer.name ?? trailer.token ?? trailer.label;
    const value = trailer.value ?? trailer.text ?? trailer.rawValue;
    if (key !== undefined && value !== undefined) {
      normalized[String(key)] = value;
    }
  }
  return normalized;
}

// REBASETRAILER-01: a closer head is decided by who produced the head commit.
// A rebase or cherry-pick keeps the author and the message, trailers included,
// but writes its own committer. So a commit whose committer has no linked login
// and an email that is neither the author's nor a closer's GitHub noreply
// address was replayed by another producer: it is not a closer commit, even
// though it carries the closer trailer. Unknown emails keep the earlier rule.
// A linked committer login is judged by `hamCommitIdentityMatches` instead.
const GITHUB_NOREPLY_EMAIL_RE = /^(?:\d+\+)?([^@\s]+)@users\.noreply\.github\.com$/;

function isCloserNoreplyEmail(email) {
  const login = GITHUB_NOREPLY_EMAIL_RE.exec(email)?.[1] || '';
  return TERMINAL_CLOSER_LINKED_LOGINS.has(login) || TERMINAL_CLOSER_LINKED_LOGINS.has(`${login}[bot]`);
}

export function closerCommitReplayedByOtherProducer(commit = {}) {
  const identity = (value) => (value && typeof value === 'object' ? value : {});
  const author = identity(commit?.author), committer = identity(commit?.committer);
  if (normalizeIdentityPart(committer.login)) return false;
  const authorEmail = gitEmail(author.email ?? commit?.commit?.author?.email);
  const committerEmail = gitEmail(committer.email ?? commit?.commit?.committer?.email);
  if (!authorEmail || !committerEmail || authorEmail === committerEmail) return false;
  return !isCloserNoreplyEmail(committerEmail);
}

export function isTerminalCloserCommitIdentity(commit = {}, { requireLinkedIdentity = false } = {}) {
  if (closerCommitReplayedByOtherProducer(commit)) {
    return { suppressed: false, reason: null, producer: 'replayed-by-non-closer' };
  }
  const message = commit?.commit?.message || commit?.message || '';
  const trailers = {
    ...parseCommitTrailers(message),
    ...normalizeCommitTrailers(commit?.trailers),
  };
  const normalizedTrailers = {};
  for (const [key, value] of Object.entries(trailers)) {
    normalizedTrailers[normalizeIdentityPart(key)] = String(value || '').trim();
  }
  const linkedLogin = (identity) => normalizeIdentityPart(typeof identity === 'object' ? identity?.login : identity);
  const hasLinkedIdentity = Boolean(linkedLogin(commit?.author) || linkedLogin(commit?.committer));
  const identityMatches = hamCommitIdentityMatches(commit, {
    trailers: normalizedTrailers,
    loginMatches: (login) => TERMINAL_CLOSER_LINKED_LOGINS.has(normalizeIdentityPart(login)),
  });
  // Remote probes must bind terminal markers to linked closer provenance.
  // Local Git has no linked logins and retains the offline trailer fallback.
  if ((requireLinkedIdentity || hasLinkedIdentity) && !identityMatches) {
    return { suppressed: false, reason: null };
  }
  const trailerKey = normalizedTrailers['closed-by'] ? 'closed-by' : 'closer';
  const trailerIdentity = normalizeTrailerIdentity(normalizedTrailers[trailerKey]);
  if (TERMINAL_CLOSER_BOT_IDENTITIES.has(trailerIdentity)) {
    return {
      suppressed: true,
      reason: 'closer-commit-trailer',
      matched: trailerKey === 'closed-by' ? 'Closed-By' : 'Closer',
    };
  }

  const closerIdentity = normalizeIdentityPart(typeof commit?.author === 'object'
    ? commit?.author?.login : commit?.author);
  // The identity branch requires a linked closer author and rejects a linked
  // foreign committer through the shared helper. Its unlinked-author fallback
  // cannot reach this branch: the required Closed-By is handled above.
  const workerTicket = normalizedTrailers['worker-ticket'] || '';
  if (TERMINAL_CLOSER_LINKED_LOGINS.has(closerIdentity) && isHamWorkerTicket(workerTicket) && identityMatches) {
    return {
      suppressed: true,
      reason: 'closer-commit-identity',
      matched: closerIdentity,
    };
  }

  return { suppressed: false, reason: null };
}

export function normalizeVerifiedCloserCommit(commitJson = {}) {
  const sha = String(commitJson?.sha || commitJson?.oid || '').trim();
  const parentSha = String(
    commitJson?.parents?.[0]?.sha
      || commitJson?.parents?.nodes?.[0]?.oid
      || commitJson?.parentSha
      || '',
  ).trim();
  const message = commitJson?.commit?.message || commitJson?.message || '';
  const changedFiles = Array.isArray(commitJson?.files)
    ? commitJson.files
      .map((file) => String(file?.filename || file?.path || '').trim())
      .filter(Boolean)
    : [];
  return {
    sha,
    parentSha,
    parentCount: commitJson?.parents?.length ?? commitJson?.parents?.nodes?.length ?? (parentSha ? 1 : 0),
    message,
    trailers: parseCommitTrailers(message),
    ...(commitJson?.commit ? { commit: commitJson.commit } : {}),
    author: commitJson?.author?.login || commitJson?.commit?.author?.login || null,
    committer: commitJson?.committer?.login || commitJson?.commit?.committer?.login || null,
    changedFiles,
  };
}

export function buildNonReviewableHeadDeltaEvidence({
  reviewedHead,
  currentHead,
  verifiedCommit,
  suppression,
  source = 'watcher-head-closer-suppression',
} = {}) {
  const normalizedCommit = normalizeVerifiedCloserCommit(verifiedCommit || {});
  const reason = String(suppression?.reason || '').trim();
  const identity = isTerminalCloserCommitIdentity(verifiedCommit || {});
  return {
    active: true,
    evidence: 'non_reviewable_head_delta',
    source,
    reviewedHead: String(reviewedHead || '').trim(),
    currentHead: String(currentHead || '').trim(),
    reason,
    suppression: {
      suppressed: suppression?.suppressed === true,
      reason,
      matched: suppression?.matched || identity?.matched || null,
    },
    commit: {
      sha: normalizedCommit.sha,
      parentSha: normalizedCommit.parentSha,
      changedFiles: normalizedCommit.changedFiles,
      trailers: normalizedCommit.trailers,
    },
    nonReviewableReason: NON_REVIEWABLE_HEAD_DELTA_REASONS.has(reason),
  };
}

export async function fetchHeadCloserVerifiedCommit({
  repoPath,
  prNumber,
  headSha,
  hqRoot = process.env.HQ_ROOT,
  env = process.env,
  signal,
  execFileImpl = execFileAsync,
  execGhWithRetryImpl = execGhWithRetry,
  fetchVerifiedCommitFromLocalGitImpl = fetchVerifiedCommitFromLocalGit,
  logger = console,
  retryBackoffMs = [250, 1000],
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  getuidImpl = process.getuid,
  statImpl = stat,
  commitCache = null,
} = {}) {
  const sha = String(headSha || '').trim();
  if (!repoPath || !sha) return null;
  // Daemon-robust: read the closer commit from the local checkout first. The remote
  // `gh api commits` fetch fails-closed in the watcher daemon context (no interactive
  // gh auth), which silently starved the hammer stale-review-head resume for every
  // closer-advanced head; local git needs no gh auth for identity.
  const localCommit = await fetchVerifiedCommitFromLocalGitImpl({
    repoPath,
    prNumber,
    headSha: sha,
    hqRoot,
    execFileImpl,
    logger,
    retryBackoffMs,
    sleepImpl,
    getuidImpl,
    statImpl,
    commitCache,
  });
  if (localCommit) {
    const localIdentity = isTerminalCloserCommitIdentity(localCommit);
    if (localIdentity?.suppressed === true) return normalizeVerifiedCloserCommit(localCommit);
  }
  const retryDelays = Array.isArray(retryBackoffMs) ? retryBackoffMs : [];
  try {
    const { stdout } = await withCloserGitHubBudget(() => execGhWithRetryImpl({
      execFileImpl,
      env,
      signal,
      args: [
        'api',
        `repos/${repoPath}/commits/${sha}`,
      ],
      retries: retryDelays.length,
      backoffMs: Number(retryDelays[0]) || 500,
      sleep: sleepImpl,
    }));
    const parsed = JSON.parse(String(stdout || '{}'));
    return normalizeVerifiedCloserCommit(parsed);
  } catch (err) {
    logger?.warn?.(
      `[watcher] closer commit verification fetch failed for ${repoPath}#${prNumber} ` +
        `head=${sha.slice(0, 12)}; failing closed: ${err?.message || err}`
    );
    throw err;
  }
}

export async function getHeadCloserCommitSuppression({
  repoPath,
  prNumber,
  headSha,
  hqRoot = process.env.HQ_ROOT,
  rootDir = publicationRoot,
  activeHammerPublicationImpl = activeHammerPublication,
  execFileImpl = execFileAsync,
  execGhWithRetryImpl: execGhImpl = execGhWithRetry,
  fetchVerifiedCommitFromLocalGitImpl: readLocalCommit = fetchVerifiedCommitFromLocalGit,
  logger = console,
  retryBackoffMs = [250, 1000],
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  getuidImpl = process.getuid,
  statImpl = stat,
  env = process.env,
  readPrTenureImpl = readPrTenure,
  time = (_step, run) => run(),
  onTenureReadError = error => logger?.warn?.(`[watcher] tenure suppression lookup unavailable for ${repoPath}#${prNumber}: ${error?.message || error}`),
  commitCache = null,
} = {}) {
  const sha = String(headSha || '').trim();
  if (!repoPath || !sha) return { suppressed: false, reason: null };
  const fetchVerifiedCommitFromLocalGitImpl = options => time('local-git', () => readLocalCommit(options));
  const execGhWithRetryImpl = options => time(options.args[1].endsWith('/comments') ? 'github-comments' : 'github-commit',
    () => execGhImpl(options));
  const active = await time('publication-and-lease', () => activeHammerPublicationImpl({ rootDir, repo: repoPath, prNumber, headSha: sha }));
  let prTenure;
  try {
    prTenure = await time('tenure', () => readPrTenureImpl({ repo: repoPath, prNumber, rootDir, env }));
  } catch (error) {
    onTenureReadError(error);
    // Unknown tenure cannot certify a closer exemption. Leave the head
    // reviewable without falling through to the untenured suppression path.
    return active ? { suppressed: true, reason: 'closer-publication-unconfirmed', headSha: sha }
      : { suppressed: false, reason: 'tenure-unavailable', headSha: sha };
  }
  if (prTenure) {
    // Retain live-writer custody as a wait, never as a terminal head proof.
    return active ? { suppressed: true, reason: 'closer-publication-unconfirmed', headSha: sha }
      : { suppressed: false, reason: 'tenure-independent-review-required', headSha: sha };
  }
  if (active) return active;
  // Daemon-robust: the terminal-closer identity is carried in the commit message
  // (`Closed-By: hammer` trailer), which local git reads without gh auth. The remote
  // probe below is the fallback for the rare case the commit is absent from the local
  // checkout, and for an author.login closer identity (not derivable locally).
  const localCommit = await fetchVerifiedCommitFromLocalGitImpl({
    repoPath,
    prNumber,
    headSha: sha,
    hqRoot,
    execFileImpl,
    logger,
    retryBackoffMs,
    sleepImpl,
    getuidImpl,
    statImpl,
    commitCache,
  });
  if (localCommit) {
    const localIdentity = isTerminalCloserCommitIdentity(localCommit);
    if (localIdentity?.suppressed === true) return localIdentity;
  }
  const retryDelays = Array.isArray(retryBackoffMs) ? retryBackoffMs : [];
  try {
    const raw = await readImmutableCommitOnce(commitCache, 'remote', repoPath, sha, async () => {
      const { stdout } = await withCloserGitHubBudget(() => execGhWithRetryImpl({
        execFileImpl,
        args: [
          'api',
          `repos/${repoPath}/commits/${sha}`,
          '--jq',
          '{sha:.sha,message:.commit.message,authorLogin:.author.login,committerLogin:.committer.login,'
            + 'authorEmail:.commit.author.email,committerEmail:.commit.committer.email,commit:{verification:.commit.verification}}',
        ],
        retries: retryDelays.length,
        backoffMs: Number(retryDelays[0]) || 500,
        sleep: sleepImpl,
      }));
      return JSON.parse(String(stdout || '{}'));
    });
    const commit = {
      sha: raw.sha || sha,
      message: raw.message || '',
      commit: raw.commit,
      author: { login: raw.authorLogin || null, email: raw.authorEmail || null },
      committer: { login: raw.committerLogin || null, email: raw.committerEmail || null },
    };
    const identity = isTerminalCloserCommitIdentity(commit, { requireLinkedIdentity: true });
    if (identity.suppressed || !prNumber) return identity;
    // HAMFINAL-02: no-diff validation has no HAM tip to suppress. An entitled
    // exact-head audit reserves this head for merge, never for another review.
    const comments = await withCloserGitHubBudget(() => execGhWithRetryImpl({ execFileImpl,
      args: ['api', `repos/${repoPath}/issues/${prNumber}/comments`, '--paginate', '--slurp'],
      retries: retryDelays.length, backoffMs: Number(retryDelays[0]) || 500, sleep: sleepImpl }));
    const pages = JSON.parse(String(comments.stdout || '[]'));
    const records = Array.isArray(pages) ? pages.flat() : [];
    if (records.some(comment => exactHammerValidation({ body: comment.body, author: comment.user?.login }, sha))) {
      return { suppressed: true, reason: 'hammer-validated-head', headSha: sha };
    }
    return identity;
  } catch (err) {
    logger?.warn?.(
      `[watcher] closer commit identity probe failed for ${repoPath}#${prNumber} ` +
        `head=${sha.slice(0, 12)}; failing closed: ${err?.message || err}`
    );
    throw err;
  }
}

export function createHeadCloserCommitSuppressionResolver(options = {}) {
  let suppressionPromise = null;
  return () => {
    if (!suppressionPromise) {
      suppressionPromise = getHeadCloserCommitSuppression(options);
    }
    return suppressionPromise;
  };
}

export async function getHeadCloserCommitSuppressionWithBoundedRetry({
  repoPath,
  prNumber,
  headSha,
  getHeadCloserCommitSuppressionImpl = getHeadCloserCommitSuppression,
  logger = console,
  retryBackoffMs = HEAD_CLOSER_SUPPRESSION_RETRY_BACKOFF_MS,
  sleepImpl = sleepMs,
  commitCache = null,
} = {}) {
  const retryDelays = Array.isArray(retryBackoffMs) ? retryBackoffMs : [];
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await getHeadCloserCommitSuppressionImpl({
        repoPath,
        prNumber,
        headSha,
        logger,
        ...(commitCache ? { commitCache } : {}),
      });
    } catch (err) {
      if (!isTransientGhError(err) || attempt >= retryDelays.length) throw err;
      const delayMs = Math.max(0, Number(retryDelays[attempt]) || 0);
      logger?.warn?.(
        `[watcher] closer commit suppression probe transient failure for ` +
        `${repoPath}#${prNumber}; retrying ${attempt + 1}/${retryDelays.length} ` +
        `after ${delayMs}ms: ${err?.message || err}`
      );
      if (delayMs > 0) await sleepImpl(delayMs);
    }
  }
}

// HAMCIWAKE-01: head identity alone does not cover an intervening worker push.
// Walk a bounded chain, proving every delta commit with the same suppression
// primitive used by review-spawn. Failure leaves the ordinary stale-head gate.
// Local Git has no linked identity and retains the historical
// trailer fallback. Remote probes bind closer trailers to linked identities;
// this chain is dispatch evidence, never standalone merge authorization.
export async function proveCloserOnlyHeadDelta({ reviewedHead, currentHead,
  maxCommits = 8, suppressionImpl = getHeadCloserCommitSuppression,
  fetchCommitImpl = fetchHeadCloserVerifiedCommit, ...options } = {}) {
  if (!reviewedHead || !currentHead || reviewedHead === currentHead) return false;
  let head = currentHead;
  const seen = new Set();
  for (let count = 0; count < maxCommits && head !== reviewedHead; count++) {
    if (!head || seen.has(head)) return false;
    seen.add(head);
    const proof = await suppressionImpl({ ...options, headSha: head });
    if (proof?.suppressed !== true || proof.reason !== 'closer-commit-trailer') return false;
    const commit = await fetchCommitImpl({ ...options, headSha: head });
    if (commit?.sha !== head || !commit.parentSha || (commit.parentCount != null && commit.parentCount !== 1)) return false;
    head = commit.parentSha;
  }
  return head === reviewedHead;
}
