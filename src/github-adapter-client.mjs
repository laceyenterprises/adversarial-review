import { externalContributionBlockReason } from './watcher-title-guardrails.mjs';
import { requireFactoryCustody } from './factory-custody.mjs';
import { githubEnvForTarget, githubTokenRole, githubOwnerTokens, GithubOwnerTokenUnavailableError, invalidateGithubOwnerTokenOnAuthFailure } from './github-owner-token.mjs';
import { loadAwareTimeoutMs, MAX_TIMER_DELAY_MS } from './load-aware-timeout.mjs';
import { readAdapterReceipt } from './producer-contracts/publication-receipt.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { awaitThrottleIfNeeded, githubCredential, isGitHubRateLimitError, rateLimitErrorObservation, recordRateLimitedCall, currentGitHubBudgetScope, markGitHubRateLimited } from './rate-limit-throttle.mjs';
import { filterGitHubBody } from './github-outbound-body.mjs';
import { recordMergeActionBestEffort } from './ama/merge-action-receipt.mjs';
import { execGhWithRetry, isTransientGhError } from './gh-cli.mjs';
import { existsSync, lstatSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isUnsupportedOperationPayload,
  isUnsupportedOperationText,
} from './github-adapter-unsupported.mjs';

const adapterReadTick = new AsyncLocalStorage();

// Logical client kinds and the adapter's documented CLI subcommands. Kinds
// without an entry are probed by name and may be refused by older adapters.
export const ADAPTER_READ_COMMANDS = Object.freeze({
  'pull-request': 'pr-state',
  'pull-request-head-state': 'pr-state',
  'pull-request-review-context': 'pr-state',
  'pull-request-review-bodies-for-head': 'pr-reviews',
  'latest-label-event': 'label-events',
  'pr-state': 'pr-state',
  'pr-reviews': 'pr-reviews',
  'issue-comments': 'issue-comments',
  labels: 'labels',
  'check-rollup': 'check-rollup',
  'label-events': 'label-events',
  'prs-by-head': 'prs-by-head',
  'search-merged-prs': 'search-merged-prs',
  'rate-limit': 'rate-limit',
});

// Capability skew is stable within a tick. Authentication/network failures are
// request-specific and must never disable an otherwise supported transport.
export async function withGitHubAdapterReadTick(run, { logger = console } = {}) {
  if (adapterReadTick.getStore()?.open) return run();
  const state = { unsupported: new Map(), open: true, logger };
  try { return await adapterReadTick.run(state, run); }
  finally { state.open = false; state.unsupported.clear(); }
}

function unsupportedReadCapability(error, kind) {
  for (const output of [error?.stdout, error?.stderr]) {
    let payload;
    try { payload = JSON.parse(String(output)); } catch { continue; }
    if (payload?.failureClass !== 'unsupported') continue;
    const command = ADAPTER_READ_COMMANDS[kind] ?? kind;
    if (payload.code === 'unsupported_command' && payload.requested === command) return command;
    if (payload.code === 'unsupported_kind' && payload.requested === kind) return command;
  }
  return null;
}

const ADAPTER_MAX_BUFFER = 25 * 1024 * 1024;
const ADAPTER_TIMEOUT_MS = 30_000;

const REVIEWER_ADAPTER_AUTH_BY_ROLE = Object.freeze({
  'grok-reviewer': { selector: 'grok-reviewer', tokenEnv: 'GH_GROK_REVIEWER_TOKEN' },
  'claude-reviewer': {
    selector: 'claude-reviewer',
    tokenEnv: 'GH_CLAUDE_REVIEWER_TOKEN',
  },
  'codex-reviewer': {
    selector: 'codex-reviewer',
    tokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
  },
  'gemini-reviewer': {
    selector: 'gemini-reviewer',
    tokenEnv: 'GH_GEMINI_REVIEWER_TOKEN',
  },
});

function reviewerRoleFromLogin(login) {
  const normalized = String(login || '').trim().toLowerCase().replace(/\[bot\]$/, '');
  if (!normalized) return null;
  for (const role of Object.keys(REVIEWER_ADAPTER_AUTH_BY_ROLE)) {
    if (
      normalized === role ||
      normalized === `${role}-lacey` ||
      normalized.endsWith(`-${role}`)
    ) {
      return role;
    }
  }
  return null;
}

function firstNonEmpty(...values) {
  for (const value of values) {
    const text = String(value || '').trim();
    if (text) return text;
  }
  return null;
}

function isFalseLike(value) {
  return ['0', 'false', 'no', 'off'].includes(String(value ?? '').trim().toLowerCase());
}

function repoRootFromHere() {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..');
}

function candidateSuperprojectAdapterPaths(rootDir = repoRootFromHere()) {
  return [
    join(rootDir, 'modules', 'github-adapter', 'bin', 'github-adapter'),
    join(rootDir, '..', 'modules', 'github-adapter', 'bin', 'github-adapter'),
    join(rootDir, '..', '..', 'modules', 'github-adapter', 'bin', 'github-adapter'),
  ];
}

function trustedAutoDiscoveryRoots(rootDir = repoRootFromHere()) {
  return [
    resolve(rootDir, 'modules', 'github-adapter'),
    resolve(rootDir, '..', 'modules', 'github-adapter'),
    resolve(rootDir, '..', '..', 'modules', 'github-adapter'),
  ];
}

function isPathWithin(childPath, parentPath) {
  const child = resolve(childPath);
  const parent = resolve(parentPath);
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function realpathOrNull(candidate, realpathImpl) {
  try {
    return resolve(realpathImpl(candidate));
  } catch {
    return null;
  }
}

function isTrustedOwner(uid) {
  const currentUid = typeof process.getuid === 'function' ? process.getuid() : null;
  return currentUid === null || [currentUid, 0].includes(uid);
}

function isTrustedDirectoryChain(startDir, trustedRoot, { statImpl }) {
  const root = resolve(trustedRoot);
  let current = resolve(startDir);
  for (;;) {
    if (!isPathWithin(current, root)) return false;
    let stats;
    try {
      stats = statImpl(current);
    } catch {
      return false;
    }
    if (!stats?.isDirectory?.()) return false;
    if ((stats.mode & 0o022) !== 0) return false;
    if (!isTrustedOwner(stats.uid)) return false;
    if (current === root) return true;
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

function isTrustedAutoDiscoveredAdapterBin(candidate, {
  rootDir = repoRootFromHere(),
  statImpl = statSync,
  lstatImpl = lstatSync,
  realpathImpl = realpathSync,
} = {}) {
  const resolved = resolve(candidate);
  let linkStats;
  try {
    linkStats = lstatImpl(resolved);
  } catch {
    return false;
  }
  if (linkStats?.isSymbolicLink?.()) return false;
  if (!linkStats?.isFile?.()) return false;
  const realCandidate = realpathOrNull(resolved, realpathImpl);
  if (!realCandidate) return false;
  const trustedRoot = trustedAutoDiscoveryRoots(rootDir)
    .map((root) => realpathOrNull(root, realpathImpl))
    .filter(Boolean)
    .find((root) => isPathWithin(realCandidate, root));
  if (!trustedRoot) return false;
  if (!isTrustedDirectoryChain(dirname(realCandidate), trustedRoot, { statImpl })) return false;

  let stats;
  try {
    stats = statImpl(realCandidate);
  } catch {
    return false;
  }
  if (!stats?.isFile?.()) return false;
  if ((stats.mode & 0o111) === 0) return false;
  if ((stats.mode & 0o022) !== 0) return false;
  if (!isTrustedOwner(stats.uid)) return false;
  return true;
}

function resolveGitHubAdapterBin({
  env = process.env,
  rootDir = repoRootFromHere(),
  existsImpl = existsSync,
  statImpl = statSync,
  lstatImpl = lstatSync,
  realpathImpl = realpathSync,
} = {}) {
  const explicit = firstNonEmpty(env.GHA_ADAPTER_BIN, env.AGENT_OS_GITHUB_ADAPTER_BIN);
  if (explicit) return explicit;
  const autoDiscovery = firstNonEmpty(env.AGENT_OS_GITHUB_ADAPTER_AUTO_DISCOVERY);
  if (isFalseLike(autoDiscovery)) return null;
  for (const candidate of candidateSuperprojectAdapterPaths(rootDir)) {
    if (existsImpl(candidate) && isTrustedAutoDiscoveredAdapterBin(candidate, {
      rootDir,
      statImpl,
      lstatImpl,
      realpathImpl,
    })) {
      return candidate;
    }
  }
  return null;
}

function normalizePrNumber(prNumber) {
  const normalized = Number(String(prNumber ?? '').trim());
  if (!Number.isInteger(normalized) || normalized <= 0) {
    throw new TypeError(`Invalid GitHub PR number: ${prNumber}`);
  }
  return normalized;
}

function parseAdapterJson(stdout, kind) {
  const text = String(stdout || '').trim();
  if (!text) {
    throw new Error(`agent_os_github_adapter.ResultEnvelope: $stdout empty ${kind} payload`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    const wrapped = new Error(`agent_os_github_adapter.ResultEnvelope: $stdout malformed ${kind} JSON: ${err?.message || err}`);
    wrapped.cause = err;
    throw wrapped;
  }
}

function buildAdapterEnv(env = process.env, repo) {
  const adapterEnv = { GHO_API_CONSUMER: env.GHO_API_CONSUMER
    || basename(process.argv[1] || 'unknown', '.mjs') };
  for (const key of [
    'PATH',
    'HOME',
    'USER',
    'LOGNAME',
    'TMPDIR',
    'GHO_RATE_LIMIT_SHARED_STATE_PATH',
    'GHO_RATE_LIMIT_THROTTLE_FLOOR',
    'GHO_GITHUB_USAGE_LOG_DIR',
    'GHO_API_CALL_LOG_DISABLE',
    'AGENT_OS_GITHUB_ADAPTER_AUTH',
    'AGENT_OS_GITHUB_ADAPTER_AUTH_MODE',
    'AGENT_OS_GITHUB_ADAPTER_TRANSPORT',
    'AGENT_OS_GITHUB_ADAPTER_ENV_TOKEN_FROM_AMBIENT_GH',
    'AGENT_OS_GITHUB_ADAPTER_ALLOW_FIXTURE_READS',
    'GH_TOKEN',
    'GITHUB_TOKEN',
    'GH_CLAUDE_REVIEWER_TOKEN',
    'GH_CODEX_REVIEWER_TOKEN',
    'GH_GEMINI_REVIEWER_TOKEN',
    'GH_CLAUDE_REVIEWER_TOKEN_SOURCE',
    'GH_CODEX_REVIEWER_TOKEN_SOURCE',
    'GH_GEMINI_REVIEWER_TOKEN_SOURCE',
    'GH_CLAUDE_REVIEWER_TOKEN_BROKER_PROVIDER',
    'GH_CODEX_REVIEWER_TOKEN_BROKER_PROVIDER',
    'GH_GEMINI_REVIEWER_TOKEN_BROKER_PROVIDER',
    'OAUTH_BROKER_URL',
    'OAUTH_BROKER_URL_FALLBACK',
    'OAUTH_BROKER_STANDBY_URL',
    'OAUTH_BROKER_SHARED_SECRET_FILE',
    'AGENT_OS_CONFIG_PATH',
    'HAM_NODE_BIN',
    'HAM_VALIDATION_NODE_BIN',
    'AGENT_OS_GITHUB_ADAPTER_BROKER_URL',
    'AGENT_OS_GITHUB_ADAPTER_BROKER_URL_FALLBACK',
    'AGENT_OS_GITHUB_ADAPTER_BROKER_SECRET_FILE',
    'AGENT_OS_GITHUB_ADAPTER_TOKEN_CACHE_DIR',
    'HQ_PYTHON3',
    'GH_CONFIG_DIR',
    'GH_HOST',
    'GITHUB_HOST',
    'LANG',
    'LC_ALL',
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'NO_PROXY',
    'http_proxy',
    'https_proxy',
    'no_proxy',
    'NODE_EXTRA_CA_CERTS',
    'SSL_CERT_FILE',
    'SSL_CERT_DIR',
    'SSL_CERT_FILE_BUNDLE',
  ]) {
    if (env[key] !== undefined) adapterEnv[key] = env[key];
  }
  if (githubOwnerTokens.routedOwner(repo) && env.GH_GROK_REVIEWER_TOKEN !== undefined) adapterEnv.GH_GROK_REVIEWER_TOKEN = env.GH_GROK_REVIEWER_TOKEN;
  if (!adapterEnv.GH_TOKEN && adapterEnv.GITHUB_TOKEN) {
    adapterEnv.GH_TOKEN = adapterEnv.GITHUB_TOKEN;
  }
  return adapterEnv;
}

export function buildBrokerAdapterEnv(env) {
  const childEnv = buildAdapterEnv(env);
  for (const key of Object.keys(childEnv)) {
    if (/^(?:GITHUB_TOKEN|GH_TOKEN|GH_.*_TOKEN)$/.test(key)) delete childEnv[key];
  }
  return childEnv;
}

function adapterAuthIndex(args) {
  return args.findLastIndex((arg, index) => (arg === '--role' || arg === '--auth')
    && /^[a-z0-9]/i.test(String(args[index + 1] || '')));
}

function adapterOperationEnv(args, env, repo) {
  return args[adapterAuthIndex(args)] === '--role'
    ? { ...buildBrokerAdapterEnv(env), AGENT_OS_GITHUB_ADAPTER_TRANSPORT: 'gh-cli' }
    : buildAdapterEnv(env, repo);
}

function appendCommonAdapterArgs(args, params = {}) {
  if (params.repo) args.push('--repo', String(params.repo));
  if (params.prNumber !== undefined) args.push('--pr-number', String(normalizePrNumber(params.prNumber)));
  if (params.headSha) args.push('--head-sha', String(params.headSha));
  if (Array.isArray(params.reviewerLogins)) {
    for (const login of params.reviewerLogins) {
      const normalized = String(login || '').trim();
      if (normalized) args.push('--reviewer-login', normalized);
    }
  }
  if (params.labelName) args.push('--label', String(params.labelName));
  if (params.currentHeadSha) args.push('--current-head-sha', String(params.currentHeadSha));
  if (params.withLabels === false) args.push('--no-labels');
  if (params.limit !== undefined) args.push('--limit', String(params.limit));
  return args;
}

function makeAdapterArgs(kind, params = {}, env = {}) {
  const command = ADAPTER_READ_COMMANDS[kind] ?? kind;
  const args = [command, '--json'];
  if (command !== 'rate-limit') {
    if (params.repo) args.push('--repo', String(params.repo));
    if (!['prs-by-head', 'search-merged-prs'].includes(command) && params.prNumber !== undefined) {
      args.push('--number', String(normalizePrNumber(params.prNumber)));
    }
  }
  if (command === 'label-events' && params.labelName) args.push('--label', String(params.labelName));
  if (command === 'prs-by-head' && params.head) args.push('--head', String(params.head));
  if (command === 'search-merged-prs') {
    if (params.ticket) args.push('--ticket', String(params.ticket));
    if (params.graphql === false) args.push('--no-graphql');
  }
  // Head/reviewer filters, label inclusion and limits are caller-side options;
  // these subcommands do not accept the unified write seam's flags.
  if (params.reviewerLogin && githubOwnerTokens.routedOwner(params.repo)) appendReviewerAuthAdapterArgs(args, params.reviewerLogin, env, params.repo);
  appendMergeAgentServiceAuthAdapterArgs(args, kind, params, env);
  return args;
}

function appendReviewerAuthAdapterArgs(args, reviewerLogin, env = {}, repo) {
  const normalized = String(reviewerLogin || '').trim().toLowerCase();
  if (!normalized) return args;
  const role = reviewerRoleFromLogin(normalized);
  const profile = REVIEWER_ADAPTER_AUTH_BY_ROLE[role];
  if (!profile && githubOwnerTokens.routedOwner(repo)) throw new GithubOwnerTokenUnavailableError();
  if (!profile || (role === 'grok-reviewer' && !githubOwnerTokens.routedOwner(repo))) return args;
  const flag = `${role.toUpperCase().replaceAll('-', '_')}_AUTH_VIA_BROKER`;
  if (repo && (githubOwnerTokens.routedOwner(repo) || env[flag] === 'true')) {
    args.push('--role', role);
    return args;
  }
  args.push(
    '--auth',
    profile.selector,
    '--auth-mode',
    'env-token',
    '--pat-env',
    profile.tokenEnv,
    '--expected-login',
    normalized
  );
  return args;
}

// Service operations use a repository-bound merge-agent credential.
function appendMergeAgentServiceAuthAdapterArgs(args, kind, params = {}, env = {}) {
  if (!params.repo || params.reviewerLogin) return args;
  const routed = githubOwnerTokens.routedOwner(params.repo);
  if (routed) {
    const token = env.GITHUB_TOKEN || env.GH_TOKEN;
    const role = githubTokenRole(token, env)
      || ((env.WATCHER_GH_AUTH_VIA_BROKER === 'true' || env.FOLLOW_UP_GH_AUTH_VIA_BROKER === 'true') ? 'merge-agent' : null);
    // The explicit head-state reader can resolve a role from the parent
    // process when the caller's environment contains only the source token.
    if (!role && kind === 'pull-request-head-state' && token) return args;
    if (!role) throw new GithubOwnerTokenUnavailableError();
    args.push('--role', role);
  } else if (kind !== 'pull-request-merge'
    && (env.WATCHER_GH_AUTH_VIA_BROKER === 'true' || env.FOLLOW_UP_GH_AUTH_VIA_BROKER === 'true')) {
    args.push('--role', 'merge-agent');
  }
  return args;
}

function makeAdapterWriteArgs(kind, params = {}, env = {}, envTokenSelector) {
  const args = ['write', '--kind', kind, '--json'];
  appendCommonAdapterArgs(args, params);
  if (params.body !== undefined) args.push('--body', filterGitHubBody(params.body, { repo: params.repo, reviewerHeadSha: params.headSha }));
  if (params.state !== undefined) args.push('--state', String(params.state));
  if (params.context !== undefined) args.push('--context', String(params.context));
  if (params.description !== undefined) args.push('--description', String(params.description));
  if (params.action !== undefined) args.push('--action', String(params.action));
  if (params.reviewerLogin) args.push('--reviewer-login', String(params.reviewerLogin));
  appendReviewerAuthAdapterArgs(args, params.reviewerLogin, env, params.repo);
  if (params.matchHeadCommit !== undefined) args.push('--match-head-commit', String(params.matchHeadCommit));
  if (params.mergeMethod !== undefined) args.push('--merge-method', String(params.mergeMethod));
  if (params.deleteBranch !== undefined) args.push(params.deleteBranch ? '--delete-branch' : '--no-delete-branch');
  if (params.admin === true) args.push('--admin');
  if (!envTokenSelector) appendMergeAgentServiceAuthAdapterArgs(args, kind, params, env);
  return args;
}

async function runGitHubAdapter(kind, params = {}, {
  execFileImpl,
  env = process.env,
  rootDir,
  timeoutMs,
} = {}) {
  if (typeof execFileImpl !== 'function') {
    throw new TypeError('runGitHubAdapter requires execFileImpl');
  }
  const adapterBin = resolveGitHubAdapterBin({ env, rootDir });
  if (!adapterBin) return null;
  const tick = adapterReadTick.getStore();
  const unsupported = tick?.open ? tick.unsupported.get(adapterBin) : null;
  if (unsupported?.has(ADAPTER_READ_COMMANDS[kind] ?? kind)) return null;
  const headStateRead = kind === 'pull-request-head-state';
  let routedExplicitToken;
  try {
    const args = makeAdapterArgs(kind, params, env);
    const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0
      ? Math.min(timeoutMs, MAX_TIMER_DELAY_MS) : loadAwareTimeoutMs(ADAPTER_TIMEOUT_MS);
    if (headStateRead) {
      if (!args.includes('--role')) {
        const sourceToken = env.GITHUB_TOKEN || env.GH_TOKEN;
        if (!sourceToken) return null;
        if (githubOwnerTokens.routedOwner(params.repo)) routedExplicitToken = sourceToken;
        args.push('--auth', 'review-service', '--auth-mode', 'env-token', '--pat-env', 'GH_TOKEN');
      }
      args.push('--timeout-seconds', String(timeout / 1000));
    }
    const execute = async (credentialEnv) => {
      const childEnv = adapterOperationEnv(args, credentialEnv, params.repo);
      if (headStateRead) {
        childEnv.AGENT_OS_GITHUB_ADAPTER_TRANSPORT = 'gh-cli';
        const { credential } = githubAdapterCredential(args, childEnv);
        await awaitThrottleIfNeeded('core', credential, { env: credentialEnv });
        await awaitThrottleIfNeeded('graphql', credential, { env: credentialEnv });
      }
      const { stdout } = await execFileImpl(adapterBin, args, {
        maxBuffer: ADAPTER_MAX_BUFFER,
        timeout: headStateRead ? Math.min(timeout + 1000, MAX_TIMER_DELAY_MS) : timeout,
        env: childEnv,
      });
      const payload = parseAdapterJson(stdout, kind);
      if (headStateRead && payload === null) throw new Error('GitHub pr-state returned no result envelope');
      if (payload?.ok === false) throw Object.assign(new Error(`${payload.message || 'GitHub adapter read failed'}; ${readAdapterReceipt(payload).diagnostics.join('; ')}`), { stdout });
      if (payload?.complete === false && !headStateRead) throw new Error('GitHub adapter read is incomplete; agent_os_github_adapter.ResultEnvelope: $.complete=false');
      return payload;
    };
    if (!routedExplicitToken) return await execute(env);
    for (let attempt = 0; ; attempt++) {
      const credentialEnv = await githubEnvForTarget(env, params.repo, { token: routedExplicitToken });
      try {
        return await execute(credentialEnv);
      } catch (error) {
        if (error.budgetDeferred || error.authOutage) throw error;
        const rejected = invalidateGithubOwnerTokenOnAuthFailure(error, credentialEnv.GH_TOKEN);
        if (!rejected || attempt > 0) throw error;
      }
    }
  } catch (error) {
    if (!headStateRead) invalidateGithubOwnerTokenOnAuthFailure(error, env.GH_TOKEN || env.GITHUB_TOKEN);
    const capability = unsupportedReadCapability(error, kind);
    if (tick?.open && capability) {
      let unavailable = tick.unsupported.get(adapterBin);
      if (!unavailable) { unavailable = new Set(); tick.unsupported.set(adapterBin, unavailable); }
      if (!unavailable.has(capability)) {
        unavailable.add(capability);
        tick.logger?.warn?.(`[github-adapter] unsupported ${capability}; skipping this read transport for the rest of the tick; using existing fallback`);
      }
    }
    if (headStateRead) {
      if (error?.budgetDeferred || error?.authOutage) throw error;
      if (capability) return null;
      let payload;
      try { payload = JSON.parse(String(error.stdout)); } catch { /* The subprocess supplied no typed failure. */ }
      const failures = Array.isArray(payload?.failures) ? [payload, ...payload.failures] : [payload];
      const limited = failures.some(failure => failure?.failureClass === 'rate_limit');
      const cooldowns = failures.map(failure => failure?.retryAfter).filter(Number.isFinite);
      const failureClass = limited ? 'rate_limit' : payload?.failureClass || 'inconclusive';
      throw Object.assign(new Error(`GitHub pr-state read failed (${failureClass})`, { cause: error }), {
        failureClass,
        retryAfter: cooldowns.length ? Math.max(...cooldowns) : null,
        ...(limited ? { rateLimited: true, githubRateLimitKind: 'secondary' } : {}),
      });
    }
    throw error;
  }
}

function adapterUnsupportedError(err) {
  if (!err) return false;
  if ([err.code, err.exitCode, err.status].some((code) => Number(code) === 78)) return true;

  // Prefer the adapter contract: failureClass:"unsupported" plus a stable code
  // such as unsupported_command/unsupported_kind/unsupported_argument. The
  // helper intentionally keeps legacy argparse input-prose detection below that
  // structured branch so older adapter binaries can still fall back cleanly.
  const candidates = [
    err?.message,
    err?.stderr,
    err?.stdout,
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (isUnsupportedOperationText(candidate)) return true;
  }

  return isUnsupportedOperationPayload(err);
}

// The parent can name an adapter call's budget only for a token it binds via
// --pat-env; otherwise the adapter's own auth selector owns the bucket. Never
// the anonymous `default` bucket, which an authenticated call does not spend.
function githubAdapterCredential(args, env = {}) {
  const index = adapterAuthIndex(args);
  const selector = index >= 0 ? args[index + 1] : 'default';
  const tokenNames = args.flatMap((arg, i) => arg === '--pat-env' ? [args[i + 1]] : []);
  const token = tokenNames.map(name => env?.[name]).find(Boolean);
  return { selector, credential: token ? githubCredential({ token, env }) : `adapter:${selector}` };
}

// Reads bind no reviewer identity: only the watcher's broker service token.
function githubAdapterReadCredential(env = process.env, repo) {
  return githubAdapterCredential(appendMergeAgentServiceAuthAdapterArgs([], 'read', { repo }, env), buildAdapterEnv(env, repo)).credential;
}

// The label adapter queries GraphQL before mutation. Its subprocess does not
// share AsyncLocalStorage with the watcher, so account failures at this seam.
async function executeLabelAdapter(execFileImpl, adapterBin, args, options) {
  const { selector, credential } = githubAdapterCredential(args, options.env);
  // Outside a watcher scope the adapter owns its own transport admission.
  // Parent accounting is needed to carry its failure into the enclosing poll.
  const scope = currentGitHubBudgetScope();
  if (scope) await awaitThrottleIfNeeded('graphql', credential);
  try {
    const result = await execFileImpl(adapterBin, args, options);
    const payload = parseAdapterJson(result.stdout, 'pull-request-label');
    if (payload.ok === false) throw Object.assign(new Error(`${payload.message || 'GitHub label mutation failed'}; ${readAdapterReceipt(payload).diagnostics.join('; ')}`), { stdout: result.stdout,
      ...(payload.failureClass === 'rate_limit' ? { githubRateLimitKind: 'secondary' } : {}) });
    return result;
  } catch (err) {
    try {
      const payload = JSON.parse(String(err.stdout || ''));
      if (payload?.ok === false && payload.failureClass === 'rate_limit') err.githubRateLimitKind = 'secondary';
    } catch { /* Unstructured adapter diagnostics carry no rate authority. */ }
    if (isGitHubRateLimitError(err) && !err.budgetDeferred) {
      const observation = rateLimitErrorObservation(err, { resource: 'graphql', requestCategory: 'labels' });
      err.rateLimited = true;
      err.observation = scope
        ? await recordRateLimitedCall('graphql', credential, { ...observation, credentialSelector: selector })
        : markGitHubRateLimited('graphql', credential, observation || {});
    }
    throw err;
  }
}

async function writeGitHubAdapter(kind, params = {}, {
  execFileImpl,
  env = process.env,
  rootDir,
  timeoutMs, envTokenSelector, beforeFactoryMutation,
} = {}) {
  if (typeof execFileImpl !== 'function') {
    throw new TypeError('writeGitHubAdapter requires execFileImpl');
  }
  const adapterBin = resolveGitHubAdapterBin({ env, rootDir });
  if (!adapterBin) return null;
  if (envTokenSelector != null) {
    // The caller already resolved an installation for this exact target.
    // Neither ambient GITHUB_TOKEN nor the default owner router can replace it.
    if (!env.GH_TOKEN || !/^[a-z0-9-]+$/.test(envTokenSelector)) return null;
    env = { ...env, GITHUB_TOKEN: env.GH_TOKEN };
  }
  const execute = kind === 'pull-request-label' ? executeLabelAdapter : (impl, bin, args, options) => impl(bin, args, options);
  const args = makeAdapterWriteArgs(kind, params, env, envTokenSelector);
  if (envTokenSelector) {
    args.push('--auth', envTokenSelector, '--auth-mode', 'env-token', '--pat-env', 'GH_TOKEN', '--transport', 'gh-cli');
  }
  await requireFactoryCustody(params.repo, `github-adapter-${kind}`);
  beforeFactoryMutation?.();
  const { stdout } = await execute(execFileImpl, adapterBin, args, {
    maxBuffer: ADAPTER_MAX_BUFFER,
    // Callers with a persisted deadline pass an already-scaled, clipped budget.
    timeout: Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, MAX_TIMER_DELAY_MS) : loadAwareTimeoutMs(ADAPTER_TIMEOUT_MS),
    env: adapterOperationEnv(args, env, params.repo),
  }).catch(error => { invalidateGithubOwnerTokenOnAuthFailure(error, env.GH_TOKEN || env.GITHUB_TOKEN); throw error; });
  const receipt = readAdapterReceipt(parseAdapterJson(stdout, kind));
  return {
    ran: true,
    payload: receipt.payload,
    ...(receipt.diagnostics.length ? { diagnostic: receipt.diagnostics.join('; ') } : {}),
  };
}

function asPayloadObject(payload, kind) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(`agent_os_github_adapter.ResultEnvelope: $ invalid; GitHub adapter ${kind} payload must be an object`);
  }
  return payload;
}

function unwrapPayload(payload, key, kind) {
  const object = asPayloadObject(payload, kind);
  return object[key] ?? object.data ?? object;
}

function normalizeAdapterPr(payload, key, kind) {
  const object = asPayloadObject(payload, kind);
  // Preserve explicit absence instead of normalizing the envelope as a PR.
  const pr = Object.hasOwn(object, key) ? object[key]
    : Object.hasOwn(object, 'data') ? object.data : object;
  if (!pr || typeof pr !== 'object' || Array.isArray(pr)) return null;
  return {
    ...pr,
    number: pr.number ?? pr.pr?.number,
    mergedAt: pr.mergedAt ?? pr.merged_at,
    closedAt: pr.closedAt ?? pr.closed_at,
  };
}

async function readAdapterReviewContext(repo, prNumber, options) {
  const tick = adapterReadTick.getStore();
  if (tick?.open) {
    const adapterBin = resolveGitHubAdapterBin({ env: options?.env ?? process.env, rootDir: options?.rootDir });
    if (tick.unsupported.get(adapterBin)?.has('issue-comments')) return null;
  }
  const payload = await runGitHubAdapter('pull-request-review-context', { repo, prNumber }, options);
  if (!payload) return null;
  const pr = normalizeAdapterPr(payload, 'rollup', 'pull-request-review-context');
  if (!pr) return null;
  const comments = pr.comments ?? await readAdapterIssueComments(repo, prNumber, options);
  if (!Array.isArray(comments)) return null;
  return { ...pr, comments: comments.map(comment => ({
    ...comment,
    author: comment.author ?? comment.user,
    createdAt: comment.createdAt ?? comment.created_at,
    authorAssociation: comment.authorAssociation ?? comment.author_association,
    authorType: comment.authorType ?? comment.user?.type,
  })) };
}

async function readAdapterHeadAndState(repo, prNumber, options) {
  const expectedPrNumber = normalizePrNumber(prNumber);
  const payload = await runGitHubAdapter('pull-request-head-state', { repo, prNumber: expectedPrNumber }, options);
  if (payload === null) return null;
  const state = typeof payload?.state === 'string' ? payload.state.toUpperCase() : null;
  if (payload?.ok !== true || payload.complete !== true
    || typeof payload.pr?.fullRepo !== 'string' || payload.pr.fullRepo.toLowerCase() !== repo.toLowerCase()
    || payload.pr.number !== expectedPrNumber
    || typeof payload.headRefOid !== 'string' || !payload.headRefOid.trim()
    || !['OPEN', 'CLOSED', 'MERGED'].includes(state)
    || (state === 'MERGED' ? typeof payload.merged_at !== 'string' || !Number.isFinite(Date.parse(payload.merged_at))
      : payload.merged_at != null)) {
    throw Object.assign(new Error('GitHub pr-state read did not verify the requested PR head and state'), {
      failureClass: 'inconclusive',
    });
  }
  return payload;
}

async function readAdapterReviewBodiesForHead(repo, prNumber, headSha, { reviewerLogins = null, ...options } = {}) {
  const payload = await runGitHubAdapter('pull-request-review-bodies-for-head', {
    repo,
    prNumber,
    headSha,
    reviewerLogins,
  }, options);
  if (!payload) return null;
  const bodies = payload.reviews ?? unwrapPayload(payload, 'bodies', 'pull-request-review-bodies-for-head');
  if (!Array.isArray(bodies)) {
    throw new Error('GitHub adapter review bodies payload must be an array');
  }
  return bodies.map((body) => {
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      return {
        author: body.author ?? body.user ?? null,
        body: String(body.body || ''),
        state: body.state ?? null,
        submittedAt: body.submittedAt ?? body.submitted_at ?? null,
        commitId: body.commitId ?? body.commit_id ?? body.commit?.oid ?? null,
      };
    }
    return String(body || '');
  });
}

async function readAdapterLatestLabelEvent(repo, prNumber, labelName, { currentHeadSha = null, ...options } = {}) {
  const payload = await runGitHubAdapter('latest-label-event', { repo, prNumber, labelName, currentHeadSha }, options);
  if (!payload) return null;
  const events = payload.events ?? [unwrapPayload(payload, 'event', 'latest-label-event')];
  if (!Array.isArray(events)) throw new Error('GitHub adapter label events must be an array');
  const event = events.filter(event => (
    String(event?.label?.name ?? event?.label ?? '').toLowerCase() === String(labelName).toLowerCase()
    && String(event?.event ?? 'labeled').toLowerCase() === 'labeled'
  )).sort((a, b) => String(a.createdAt ?? a.created_at ?? '').localeCompare(String(b.createdAt ?? b.created_at ?? ''))).at(-1);
  // A label timeline without a code anchor cannot authorize the current head.
  if (!event || (currentHeadSha && (event.headSha !== currentHeadSha || !event.codeScopedAt))) return null;
  return { ...event, actor: typeof event.actor === 'string' ? { login: event.actor } : event.actor };
}

async function readAdapterIssueComments(repo, prNumber, { reviewerLogin, ...options } = {}) {
  const payload = await runGitHubAdapter('issue-comments', { repo, prNumber, reviewerLogin }, options);
  if (!payload) return null;
  const comments = unwrapPayload(payload, 'comments', 'issue-comments');
  if (!Array.isArray(comments)) {
    throw new Error('GitHub adapter issue-comments payload must be an array');
  }
  return comments;
}

async function readAdapterOpenPullRequests(repo, options) {
  const payload = await runGitHubAdapter('open-pull-requests', { repo }, options);
  if (!payload) return null;
  const pullRequests = unwrapPayload(payload, 'pullRequests', 'open-pull-requests');
  if (!Array.isArray(pullRequests)) {
    throw new Error('GitHub adapter open-pull-requests payload must be an array');
  }
  return pullRequests;
}

async function readAdapterPullRequest(repo, prNumber, options) {
  const payload = await runGitHubAdapter('pull-request', { repo, prNumber }, options);
  if (!payload) return null;
  return normalizeAdapterPr(payload, 'pullRequest', 'pull-request');
}

async function readAdapterPullRequestDiff(repo, prNumber, options) {
  const payload = await runGitHubAdapter('pull-request-diff', { repo, prNumber }, options);
  if (!payload) return null;
  if (typeof payload === 'string') return payload.trim() ? payload : null;
  const diff = payload.diff ?? payload.representation ?? payload.data;
  if (typeof diff !== 'string') {
    throw new Error('GitHub adapter pull-request-diff payload must contain a string diff');
  }
  return diff.trim() ? diff : null;
}

async function writeAdapterPullRequestReview(repo, prNumber, { body, reviewerLogin = null } = {}, options = {}) {
  const headSha = options.reviewerHeadSha || options.headSha;
  body = filterGitHubBody(body, { ...options, repo, reviewerHeadSha: headSha });
  return writeGitHubAdapter('pull-request-review', { repo, prNumber, body, reviewerLogin, headSha }, options);
}

async function writeAdapterIssueComment(repo, prNumber, { body, reviewerLogin = null } = {}, options) {
  body = filterGitHubBody(body, { repo, ...options });
  return writeGitHubAdapter('issue-comment', { repo, prNumber, body, reviewerLogin }, options);
}

async function writeAdapterCommitStatus(repo, headSha, {
  state,
  context,
  description,
} = {}, options) {
  return writeGitHubAdapter('commit-status', { repo, headSha, state, context, description }, options);
}

async function writeAdapterPullRequestLabel(repo, prNumber, { action, labelName } = {}, options) {
  return writeGitHubAdapter('pull-request-label', { repo, prNumber, action, labelName }, options);
}

function adapterMergeRefused(payload) {
  return payload?.ok === false && !payload.merged && payload.state !== 'MERGED'
    && !payload.idempotent && !payload.data?.idempotent
    && !isUnsupportedOperationPayload(payload)
    && payload.failureClass === 'permanent'
    && !/head[ -]?(mismatch|changed)|head sha did not match|stale[ -]?(head|revision)|match.head.commit|404|not found/i.test(JSON.stringify(payload))
    && !/already merged/i.test(JSON.stringify(payload))
    && !isTransientGhError({ code: payload.code, stderr: JSON.stringify(payload) });
}

async function writeAdapterPullRequestMerge(repo, prNumber, {
  body,
  matchHeadCommit,
  mergeMethod = 'squash',
  deleteBranch = true,
  admin = false,
} = {}, options) {
  // The deployed adapter merge contract cannot forward an explicit commit body.
  // Decline this seam so callers use gh with the sanitized body.
  const env = options?.env || process.env;
  const logger = options?.logger || console;
  if (body !== undefined) {
    logger?.warn?.(`[github-adapter] explicit merge message unsupported for ${repo}#${prNumber}; declining adapter, caller must use gh with explicit subject/body`);
    return { ran: false };
  }
  const external = await externalContributionBlockReason(repo, prNumber, {
    env, execFileImpl: options?.execFileImpl, timeoutMs: options?.timeoutMs, signal: options?.signal,
  });
  if (external) return { ran: true, payload: { merged: false, reason: external } };
  const args = { hqRoot: options?.hqRoot ?? env.HQ_ROOT, repo, prNumber, headSha: matchHeadCommit,
    producerClass: options?.producerClass || 'ama-daemon', action: 'gh pr merge', executedAt: new Date().toISOString() };
  let result;
  try {
    result = await writeGitHubAdapter('pull-request-merge', {
      repo, prNumber, matchHeadCommit, mergeMethod, deleteBranch, admin,
    }, options);
  } catch (error) {
    if (options?.recordReceipt !== false && !adapterUnsupportedError(error) && !isTransientGhError(error)) {
      // A failed subprocess is not a refusal. Require a permanent structured
      // adapter decision; timeouts and already-merged replies prove no refusal.
      for (const output of [error.stdout, error.stderr]) {
        let payload;
        try { payload = JSON.parse(String(output)); } catch { continue; }
        if (payload?.failureClass === 'permanent' && adapterMergeRefused(payload)) {
          recordMergeActionBestEffort({ ...args, executedAt: new Date().toISOString(), merged: false, reason: 'permanent-merge-rejection' }, logger);
          break;
        }
      }
    }
    throw error;
  }
  // Callers with fallback/retry paths own the final receipt for the operation.
  if (options?.recordReceipt === false) return result;
  if (result?.ran && (result.payload?.ok === true || result.payload?.merged === true || result.payload?.state === 'MERGED') && !result.payload?.idempotent
    && !result.payload?.data?.idempotent && !/already merged/i.test(JSON.stringify(result.payload))) {
    try {
      // Read GitHub directly: the adapter's cached read is not terminal authority.
      const live = await execGhWithRetry({
        execFileImpl: options?.execFileImpl,
        args: ['pr', 'view', String(prNumber), '--repo', repo, '--json', 'state,headRefOid,mergedAt'],
        env,
        timeoutMs: loadAwareTimeoutMs(15_000),
      });
      const pr = JSON.parse(live.stdout);
      if (pr.state === 'MERGED' && pr.headRefOid === matchHeadCommit && pr.mergedAt) {
        recordMergeActionBestEffort({ ...args, executedAt: new Date().toISOString(), merged: true }, logger);
      }
    } catch (error) { logger?.warn?.(`[merge-action] API post-merge verification unavailable: ${error.message}`); }
  }
  if (result?.ran && adapterMergeRefused(result.payload)) {
    recordMergeActionBestEffort({ ...args, executedAt: new Date().toISOString(), merged: false, reason: 'permanent-merge-rejection' }, logger);
  }
  return result;
}

const __test__ = {
  githubAdapterCredential,
  adapterUnsupportedError,
  buildAdapterEnv,
  candidateSuperprojectAdapterPaths,
  appendReviewerAuthAdapterArgs,
  appendMergeAgentServiceAuthAdapterArgs,
  isTrustedAutoDiscoveredAdapterBin,
  makeAdapterArgs,
  makeAdapterWriteArgs,
  parseAdapterJson,
  runGitHubAdapter,
  resolveGitHubAdapterBin,
  trustedAutoDiscoveryRoots,
};

export {
  buildAdapterEnv,
  adapterUnsupportedError,
  githubAdapterReadCredential,
  __test__,
  readAdapterHeadAndState,
  readAdapterIssueComments,
  readAdapterLatestLabelEvent,
  readAdapterOpenPullRequests,
  readAdapterPullRequestDiff,
  readAdapterPullRequest,
  readAdapterReviewBodiesForHead,
  readAdapterReviewContext,
  resolveGitHubAdapterBin,
  writeAdapterCommitStatus,
  writeAdapterIssueComment,
  writeAdapterPullRequestLabel,
  writeAdapterPullRequestMerge,
  writeAdapterPullRequestReview,
};
