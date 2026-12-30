import {
  findingBatchKbSource, KB_SOURCE_HOLD, kbRepoSlug, readFindingBatchKbPolicy,
} from './finding-batch-kb-source.mjs';
import { execGhWithRetry } from './gh-cli.mjs';
import { verifyNoCiConfigured } from './ama/no-ci-configured.mjs';

// KBCLOSE-01: a knowledge-base repository is one declared in kb-repos.json (the
// agent-os KB write-authority boundary). This module only answers questions about
// that declaration; it adds no configuration of its own.

// KB commits are accepted only from this worker class with a source agent.
export const KB_WORKER_CLASS = 'iq';

const MEMO_TTL_MS = 60_000;
const MEMO_MAX = 256;
const memo = new Map();
const isSha = sha => typeof sha === 'string' && /^[a-f0-9]{40}$/i.test(sha);

function remember(key, value, now) {
  if (memo.size >= MEMO_MAX) memo.delete(memo.keys().next().value);
  memo.set(key, { value, at: now });
  return value;
}

function recall(key, now) {
  const hit = memo.get(key);
  if (!hit) return undefined;
  if (now - hit.at > MEMO_TTL_MS) { memo.delete(key); return undefined; }
  return hit.value;
}

/** The KB policy when `repo` is declared in it; otherwise null. */
export function kbPolicyForRepo(repo, env = process.env, policy = undefined) {
  const read = policy === undefined ? readFindingBatchKbPolicy(env) : policy;
  return read?.repos.has(kbRepoSlug(String(repo || ''))) ? read : null;
}

export const isKbRepository = (repo, env = process.env, policy = undefined) =>
  kbPolicyForRepo(repo, env, policy) !== null;

/**
 * Worker route for any remediation, hammer or closer dispatch.
 *
 * - `{ kb: false }`: not a KB repository; dispatch is unchanged.
 * - `{ kb: true, workerClass, kbSourceAgent }`: dispatch as `iq` for that agent.
 * - `{ kb: true, hold, detail }`: the source agent is ambiguous or unresolvable.
 *   The caller holds with the existing KB-source reason and surfaces an
 *   operator next action; it never falls back to a code worker class.
 * - `{ kb: true, deferred }`: the commit read was transient; retry next pass.
 */
export async function resolveKbDispatchRoute({
  repo, prNumber, headSha, env = process.env, execFileImpl, signal, logger, policy, now = Date.now(),
} = {}) {
  const kbPolicy = kbPolicyForRepo(repo, env, policy);
  if (!kbPolicy) return { kb: false };
  if (signal?.aborted) return { kb: true, deferred: 'KB source read aborted' };
  const key = `source|${kbPolicy.hash}|${String(repo).toLowerCase()}|${prNumber}|${String(headSha).toLowerCase()}`;
  const cached = recall(key, now);
  if (cached) return cached;
  const { agent, detail, deferred, missingCommits } = await findingBatchKbSource({
    policy: kbPolicy, repo, sources: [{ prNumber: Number(prNumber), headSha }], env, execFileImpl, signal, logger,
  });
  if (signal?.aborted) return { kb: true, deferred: 'KB source read aborted' };
  if (deferred) return { kb: true, deferred };
  if (agent) return remember(key, { kb: true, workerClass: KB_WORKER_CLASS, kbSourceAgent: agent }, now);
  return remember(key, { kb: true, hold: KB_SOURCE_HOLD,
    detail: detail || 'no source commit attribution', missingCommits,
    interactiveSourceAgent: kbPolicy.agents.get(kbPolicy.interactiveSourceAgent?.toLowerCase())
      ?.repos.has(kbRepoSlug(repo)) ? kbPolicy.interactiveSourceAgent : null }, now);
}

/** Rewrites `hq dispatch` argv for a KB route; other routes return `args` unchanged. */
export function applyKbDispatchRoute(args, route) {
  if (!route?.kbSourceAgent) return args;
  const out = [...args];
  const at = out.indexOf('--worker-class');
  if (at < 0) throw new Error('KB dispatch requires an explicit worker class');
  out[at + 1] = route.workerClass;
  const prior = out.indexOf('--kb-source-agent');
  if (prior >= 0) out.splice(prior, 2);
  return [...out, '--kb-source-agent', route.kbSourceAgent];
}

/** Commit guidance for a worker already routed with an authorized KB source. */
export function kbCommitGuidance(agent) {
  if (!agent) return '';
  return `
## KB commit procedure
For every new commit, use \`hq kb commit --repo-path "$PWD" --source-agent ${JSON.stringify(agent)} --subject "<subject>" --path <path>\`, repeating \`--path\` for each changed path. Supply the launch and worker IDs with \`--launch-request "$HQ_LAUNCH_REQUEST_ID" --worker-id "$HQ_WORKER_ID"\` when available. Pass each required role trailer as a separate \`--trailer 'Key: value'\` argument so the writer keeps all trailers in one footer. This replaces plain Git commit commands in the procedure. Preserve the existing publication and verification steps.
`;
}

/** Operator-facing result for a KB route that cannot dispatch. */
export function kbRouteHold(route) {
  return route.hold
    ? { dispatched: false, skipMergeAgent: true, needsOperator: true, reason: route.hold,
      operatorReason: route.hold, detail: route.detail }
    : { dispatched: false, skipMergeAgent: true, recoveryWait: true, retryAfterMs: 30_000,
      reason: 'kb-source-read-deferred', detail: route.deferred };
}

/**
 * True when the base branch has no required status checks (classic protection or
 * rulesets) AND the exact head has no check runs or status contexts. Any unread
 * or unknown evidence is false, so "no checks yet" right after a push still waits.
 */
export async function kbNoRequiredChecks({ repo, env = process.env, policy, ...options } = {}) {
  if (!isKbRepository(repo, env, policy)) return false;
  return repoNoCiConfigured({ ...options, repo, env, scanConfigFiles: false });
}

/** Prove absence of CI, including config files unless the caller has a KB declaration. */
export async function repoNoCiConfigured({
  repo, base, head, env = process.env, execFileImpl, signal, logger, now = Date.now(), fresh = false,
  scanConfigFiles = true,
} = {}) {
  if (typeof repo !== 'string' || !/^[a-z\d-]+\/[a-z\d_.-]+$/i.test(repo)
    || /\/\.+$/.test(repo) || !base || !isSha(head)) return false;
  const key = `checks|${scanConfigFiles}|${repo.toLowerCase()}|${base}|${head.toLowerCase()}`;
  const cached = recall(key, now);
  // Fresh admission bypasses cached permission. A recent refusal still holds.
  if (cached === false || (!fresh && cached === true)) return cached;
  const proof = await verifyNoCiConfigured({
    repo, base, head, logger, scanConfigFiles,
    get: async (path, { paginate = false } = {}) => {
      const { stdout } = await execGhWithRetry({ execFileImpl,
        args: ['api', path, ...(paginate ? ['--paginate', '--slurp'] : [])],
        timeoutMs: 15_000, retries: 0, env, signal });
      return JSON.parse(stdout);
    },
  }).catch(() => undefined);
  // A transient read is not evidence either way; do not remember it.
  return proof === undefined ? false : remember(key, proof !== null, now);
}

/**
 * Distinct authors of the PR's commits, recorded as unconfirmed committers when
 * no build-completion identity resolves. An unreadable list throws.
 */
export async function readUnconfirmedCommitters({
  repo, prNumber, headSha, env = process.env, execFileImpl, execGhWithRetryImpl = execGhWithRetry, signal,
} = {}) {
  const read = async (...args) => (await execGhWithRetryImpl({ execFileImpl, env, signal,
    timeoutMs: 15_000, args: ['api', ...args] })).stdout;
  const pr = `repos/${repo}/pulls/${prNumber}`;
  const { base, head, commits } = JSON.parse(await read(pr));
  if (!isSha(headSha) || head?.sha !== headSha || !isSha(base?.sha)
    || !Number.isSafeInteger(commits) || commits < 1) throw new Error('commit range unavailable');
  // Use immutable refs throughout pagination. The PR commit list is mutable
  // and GitHub caps it at 250 commits.
  const endpoint = `repos/${repo}/compare/${base.sha}...${headSha}`;
  const rows = await read(`${endpoint}?per_page=100`, '--paginate', '--jq',
    '.commits[] | {sha, login: .author.login, name: .commit.author.name} | @json');
  const authors = String(rows).trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  const names = authors.map(({ login, name }) =>
    [login, name].find(value => typeof value === 'string' && value.trim())?.trim());
  if (authors.length !== commits || authors.at(-1)?.sha !== headSha
    || authors.some(author => !isSha(author.sha)) || new Set(authors.map(author => author.sha)).size !== commits
    || names.some(name => !name)) throw new Error('complete commit authors unavailable');
  return [...new Set(names)].sort();
}

export function resetKbRepositoryMemoForTesting() {
  memo.clear();
}
