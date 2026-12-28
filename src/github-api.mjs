import { githubEnvForTarget, githubOwnerTokens } from './github-owner-token.mjs';
import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';
import { meteredExecFile, parseGhApiHttpEnvelope } from './metered-gh.mjs';
import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createWatcherOctokit } from './conditional-request.mjs';
import { withHammerToken } from './hammer-token.mjs';

import { apiStatusFromError, recordApiCall } from './api-telemetry.mjs';
import {
  githubAdapterReadCredential,
  readAdapterHeadAndState,
  readAdapterReviewBodiesForHead,
  readAdapterReviewContext,
  resolveGitHubAdapterBin,
} from './github-adapter-client.mjs';
import { execGhWithRetry, isTransientGhError } from './gh-cli.mjs';
import { awaitThrottleIfNeeded, isGitHubRateLimitError } from './rate-limit-throttle.mjs';

const execFileAsync = promisify(execFile);
const PAGE_SIZE = 100;
const MAX_GRAPHQL_CONNECTION_PAGES = 100;
const GH_MAX_BUFFER = 10 * 1024 * 1024;
// Bound every gh subprocess call so a hung `gh` (network partition, gh internal
// hang) rejects instead of awaiting forever. A no-timeout gh call froze the
// adversarial-watcher's event loop for 30+ min on 2026-08-13 (main-thread
// uv__io_poll/kevent hang, 0 reviews dispatched, 6 PRs starved). SIGKILL so a
// wedged gh is force-reaped rather than lingering on SIGTERM. Override via
// AGENT_OS_GH_API_EXEC_TIMEOUT_MS.
const GH_EXEC_TIMEOUT_MS = (() => {
  const raw = Number.parseInt(process.env.AGENT_OS_GH_API_EXEC_TIMEOUT_MS || '', 10);
  return Number.isInteger(raw) && raw > 0 ? raw : 120_000;
})();
const GH_EXEC_RETRIES = (() => {
  const raw = Number.parseInt(process.env.AGENT_OS_GH_API_EXEC_RETRIES || '', 10);
  return Number.isInteger(raw) && raw >= 0 ? raw : 2;
})();
const GH_EXEC_RETRY_BACKOFF_MS = (() => {
  const raw = Number.parseInt(process.env.AGENT_OS_GH_API_EXEC_RETRY_BACKOFF_MS || '', 10);
  return Number.isInteger(raw) && raw >= 0 ? raw : 500;
})();
const GRAPHQL_COMPLEXITY_PATTERN = /\b(complexity|cost limit|maximum cost|resource limit)\b/i;
const GRAPHQL_COMPLEXITY_ERROR_TYPES = new Set([
  'MAX_COMPLEXITY_EXCEEDED',
  'MAX_NODE_LIMIT_EXCEEDED',
  'MAX_QUERY_COST_EXCEEDED',
  'RESOURCE_LIMIT_EXCEEDED',
]);
const SUBMITTED_REVIEW_STATES = new Set(['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED']);

const GRAPHQL_ROLLUP_QUERY = `
query PullRequestRollup(
  $owner: String!
  $repo: String!
  $prNumber: Int!
  $commentsFirst: Int
  $commentsAfter: String
  $reviewsFirst: Int
  $reviewsAfter: String
  $checksFirst: Int
  $checksAfter: String
) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $prNumber) {
      id
      number
      title
      body
      state
      mergedAt
      closedAt
      createdAt
      updatedAt
      headRefName
      baseRefName
      baseRefOid
      headRefOid
      mergeable
      mergeStateStatus
      author {
        login
      }
      labels(first: 100) {
        nodes {
          name
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
      comments(first: $commentsFirst, after: $commentsAfter) {
        nodes {
          id
          authorAssociation
          author {
            __typename
            login
          }
          body
          createdAt
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
      reviews(first: $reviewsFirst, after: $reviewsAfter) {
        nodes {
          id
          author {
            __typename
            login
          }
          body
          state
          submittedAt
          commit {
            oid
          }
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
      commits(last: 1) {
        nodes {
          commit {
            statusCheckRollup {
              contexts(first: $checksFirst, after: $checksAfter) {
                nodes {
                  __typename
                  ... on CheckRun {
                    name
                    detailsUrl
                    conclusion
                    completedAt
                    status
                  }
                  ... on StatusContext {
                    context
                    state
                    createdAt
                  }
                }
                pageInfo {
                  hasNextPage
                  endCursor
                }
              }
            }
          }
        }
      }
    }
  }
}
`;

const GRAPHQL_PR_METADATA_QUERY = `
query PullRequestRollupMetadata(
  $owner: String!
  $repo: String!
  $prNumber: Int!
) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $prNumber) {
      id
      number
      title
      body
      state
      mergedAt
      closedAt
      createdAt
      updatedAt
      headRefName
      baseRefName
      baseRefOid
      headRefOid
      mergeable
      mergeStateStatus
      author {
        login
      }
      labels(first: 100) {
        nodes {
          name
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
}
`;

const GRAPHQL_LABELS_ONLY_QUERY = `
query PullRequestRollupLabels(
  $owner: String!
  $repo: String!
  $prNumber: Int!
  $labelsFirst: Int!
  $labelsAfter: String
) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $prNumber) {
      labels(first: $labelsFirst, after: $labelsAfter) {
        nodes {
          name
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
}
`;

const GRAPHQL_COMMENTS_ONLY_QUERY = `
query PullRequestRollupComments(
  $owner: String!
  $repo: String!
  $prNumber: Int!
  $commentsFirst: Int!
  $commentsAfter: String
) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $prNumber) {
      comments(first: $commentsFirst, after: $commentsAfter) {
        nodes {
          id
          authorAssociation
          author {
            __typename
            login
          }
          body
          createdAt
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
}
`;

const GRAPHQL_PR_COMMIT_SUBJECTS_QUERY = `
query PullRequestCommitSubjects(
  $owner: String!
  $repo: String!
  $prNumber: Int!
  $commitLast: Int!
) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $prNumber) {
      headRefOid
      baseRefOid
      commits(last: $commitLast) {
        nodes {
          commit {
            messageHeadline
            message
          }
        }
      }
    }
  }
}
`;

const GRAPHQL_REVIEWS_ONLY_QUERY = `
query PullRequestRollupReviews(
  $owner: String!
  $repo: String!
  $prNumber: Int!
  $reviewsFirst: Int!
  $reviewsAfter: String
) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $prNumber) {
      reviews(first: $reviewsFirst, after: $reviewsAfter) {
        nodes {
          id
          author {
            __typename
            login
          }
          body
          state
          submittedAt
          commit {
            oid
          }
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
}
`;

const GRAPHQL_CHECKS_ONLY_QUERY = `
query PullRequestRollupChecks(
  $owner: String!
  $repo: String!
  $headRefOid: GitObjectID!
  $checksFirst: Int!
  $checksAfter: String
) {
  repository(owner: $owner, name: $repo) {
    object(oid: $headRefOid) {
      ... on Commit {
        statusCheckRollup {
          contexts(first: $checksFirst, after: $checksAfter) {
            nodes {
              __typename
              ... on CheckRun {
                name
                detailsUrl
                conclusion
                completedAt
                status
              }
              ... on StatusContext {
                context
                state
                createdAt
              }
            }
            pageInfo {
              hasNextPage
              endCursor
            }
          }
        }
      }
    }
  }
}
`;

const GRAPHQL_PR_HEAD_STATE_QUERY = `
query PullRequestHeadState(
  $owner: String!
  $repo: String!
  $prNumber: Int!
) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $prNumber) {
      state
      mergedAt
      closedAt
      headRefOid
      author {
        login
      }
      labels(first: 100) {
        nodes {
          name
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
}
`;

const GRAPHQL_PR_HEAD_ONLY_QUERY = `
query PullRequestHeadOnly(
  $owner: String!
  $repo: String!
  $prNumber: Int!
) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $prNumber) {
      state
      mergedAt
      closedAt
      headRefOid
      author {
        login
      }
    }
  }
}
`;

const GRAPHQL_REVIEW_CONTEXT_QUERY = `
query PullRequestReviewContext(
  $owner: String!
  $repo: String!
  $prNumber: Int!
  $commentsFirst: Int!
  $commentsAfter: String
) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $prNumber) {
      id
      number
      title
      body
      state
      mergedAt
      closedAt
      createdAt
      updatedAt
      headRefName
      baseRefName
      baseRefOid
      headRefOid
      mergeable
      mergeStateStatus
      author {
        login
      }
      comments(first: $commentsFirst, after: $commentsAfter) {
        nodes {
          id
          authorAssociation
          author {
            __typename
            login
          }
          body
          createdAt
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
}
`;

function normalizeCommitSubject(commit) {
  const message = String(
    commit?.commit?.messageHeadline
    || commit?.messageHeadline
    || commit?.commit?.message
    || commit?.message
    || ''
  );
  const subject = message.split(/\r?\n/, 1)[0].trim();
  return subject || null;
}

function splitRepo(repo) {
  const match = /^([^/]+)\/([^/]+)$/.exec(String(repo || '').trim());
  if (!match) {
    throw new TypeError(`Invalid GitHub repo slug: ${repo}`);
  }
  return { owner: match[1], repo: match[2] };
}

function normalizePrNumber(prNumber) {
  const normalized = Number(String(prNumber ?? '').trim());
  if (!Number.isInteger(normalized) || normalized <= 0) {
    throw new TypeError(`Invalid GitHub PR number: ${prNumber}`);
  }
  return normalized;
}

function normalizeAuthor(author) {
  const login = String(author?.login || '').trim();
  return login ? { login } : null;
}

function normalizeLogin(login) {
  // GitHub App actors (the reviewer bots) surface their login as
  // `<app-slug>[bot]` in the REST reviews API, but the trusted-reviewer set is
  // configured/derived as the bare slug (`lacey-codex-reviewer`). Strip the
  // GitHub-reserved `[bot]` actor-type suffix so the AMA anti-spoof filter in
  // `fetchReviewBodiesForHead` matches App-bot reviews. This does NOT weaken the
  // anti-spoof guarantee: GitHub usernames cannot contain `[` or `]`, so only
  // genuine App actors ever carry the suffix and no human account can forge it.
  return String(login || '')
    .trim()
    .toLowerCase()
    .replace(/\[bot\]$/, '');
}

function normalizeLabel(label) {
  const name = String(label?.name || '').trim();
  return name ? { name } : null;
}

function normalizeLabels(labelsConnection) {
  const source = Array.isArray(labelsConnection)
    ? labelsConnection
    : (labelsConnection?.nodes || []);
  return source
    .map(normalizeLabel)
    .filter(Boolean);
}

// UNTRUSTEDPR-01: association and App-ness ride along so prompt builders can
// drop comment text from authors the fleet does not trust.
function commentTrustFields(association, authorType) {
  return {
    ...(association ? { authorAssociation: String(association) } : {}),
    ...(authorType === 'Bot' ? { authorType: 'Bot' } : {}),
  };
}

function normalizeComment(comment) {
  return {
    id: comment?.id == null ? null : String(comment.id),
    ...(comment?.node_id ? { node_id: comment.node_id } : {}),
    author: normalizeAuthor(comment?.author),
    ...commentTrustFields(comment?.authorAssociation, comment?.authorType || comment?.author?.__typename),
    body: String(comment?.body || ''),
    createdAt: comment?.createdAt || null,
  };
}

function normalizeReview(review) {
  return {
    id: review?.id == null ? null : String(review.id),
    commitId: review?.commitId || review?.commit?.oid || review?.commit_id || null,
    author: normalizeAuthor(review?.author),
    ...(review?.authorType === 'Bot' || review?.author?.__typename === 'Bot' ? { authorType: 'Bot' } : {}),
    body: String(review?.body || ''),
    state: review?.state || null,
    submittedAt: review?.submittedAt || null,
  };
}

function normalizeCheck(node) {
  if (!node) return null;
  if (node.__typename === 'StatusContext') {
    return {
      __typename: 'StatusContext',
      context: String(node.context || '').trim() || null,
      name: String(node.context || '').trim() || null,
      conclusion: node.state || node.conclusion || null,
      completedAt: node.createdAt || node.completedAt || null,
    };
  }
  return {
    name: String(node.name || '').trim() || null,
    ...(node.status && node.status !== 'COMPLETED' ? { status: node.status } : {}),
    ...(node.detailsUrl ? { detailsUrl: node.detailsUrl } : {}),
    conclusion: node.conclusion || node.status || null,
    completedAt: node.completedAt || null,
  };
}

function normalizeRollup(pr, {
  labels = null,
  comments = [],
  reviews = [],
  checks = [],
} = {}) {
  // The exported contract is normalized across GraphQL and legacy fallback:
  // node ids are string-or-null, authors are {login}-or-null, collections are
  // arrays, and state is lower-case open/closed/merged.
  const state = typeof pr?.state === 'string' ? pr.state.toLowerCase() : pr?.state || null;
  const truncatedConnections = collectGraphqlTruncatedConnections(labels, comments, reviews, checks);
  return {
    id: pr?.id ?? null,
    number: Number.isInteger(Number(pr?.number)) ? Number(pr.number) : null,
    title: String(pr?.title || ''),
    body: String(pr?.body || ''),
    state,
    mergedAt: pr?.mergedAt || null,
    closedAt: pr?.closedAt || null,
    createdAt: pr?.createdAt || null,
    updatedAt: pr?.updatedAt || null,
    headRefName: pr?.headRefName || null,
    baseRefName: pr?.baseRefName || null,
    ...(pr?.baseRefOid ? { baseRefOid: pr.baseRefOid } : {}),
    headRefOid: pr?.headRefOid || null,
    mergeable: pr?.mergeable || null,
    mergeStateStatus: pr?.mergeStateStatus || null,
    author: normalizeAuthor(pr?.author),
    labels: labels || normalizeLabels(pr?.labels),
    comments,
    reviews,
    checks,
    ...(truncatedConnections.length > 0
      ? { truncated: true, truncatedConnections }
      : {}),
  };
}

function normalizeAdapterReviewContext(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('GitHub adapter review-context payload must be an object');
  }
  const normalized = normalizeRollup(payload, {
    labels: [],
    comments: Array.isArray(payload.comments) ? payload.comments.map(normalizeComment) : [],
    reviews: [],
    checks: [],
  });
  if (!Number.isInteger(normalized.number)) {
    throw new Error('GitHub adapter review-context payload missing PR number');
  }
  if (!normalized.headRefOid) {
    throw new Error('GitHub adapter review-context payload missing headRefOid');
  }
  return {
    ...normalized,
    mergeable: null,
    mergeStateStatus: null,
    labels: [],
    reviews: [],
    checks: [],
  };
}

function normalizeHeadAndStateShape({
  state,
  mergedAt = null,
  closedAt = null,
  headRefOid = null,
  author = null,
  labels = [],
  truncatedConnections = [],
} = {}) {
  return {
    state: typeof state === 'string' ? state.toLowerCase() : state || null,
    mergedAt: mergedAt || null,
    closedAt: closedAt || null,
    headRefOid: headRefOid || null,
    author: normalizeAuthor(author),
    labels,
    ...(truncatedConnections.length > 0
      ? { truncated: true, truncatedConnections }
      : {}),
  };
}

function markGraphqlTruncated(items, connectionName) {
  const existing = Array.isArray(items?.graphqlTruncatedConnections)
    ? items.graphqlTruncatedConnections
    : [];
  Object.defineProperty(items, 'graphqlTruncated', {
    value: true,
    configurable: true,
  });
  Object.defineProperty(items, 'graphqlTruncatedConnections', {
    value: [...new Set([...existing, connectionName])],
    configurable: true,
  });
  return items;
}

function appendGraphqlItemsPreservingTruncation(target, source, connectionName) {
  target.push(...source);
  if (source?.graphqlTruncated) {
    markGraphqlTruncated(target, connectionName);
  }
}

function collectGraphqlTruncatedConnections(...lists) {
  return [...new Set(lists.flatMap((list) => (
    Array.isArray(list?.graphqlTruncatedConnections) ? list.graphqlTruncatedConnections : []
  )))];
}

function copyEnvValue(source, target, key) {
  if (source[key] !== undefined) target[key] = source[key];
}

function buildGhEnv(env = process.env) {
  const ghEnv = {};
  for (const key of [
    'PATH',
    'HOME',
    'USER',
    'LOGNAME',
    'TMPDIR',
    'GH_TOKEN',
    'GITHUB_TOKEN',
    'GH_ENTERPRISE_TOKEN',
    'GITHUB_ENTERPRISE_TOKEN',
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
    copyEnvValue(env, ghEnv, key);
  }
  if (!ghEnv.GH_TOKEN && ghEnv.GITHUB_TOKEN) {
    ghEnv.GH_TOKEN = ghEnv.GITHUB_TOKEN;
  }
  return ghEnv;
}

function execReviewGh(execFileImpl, args, env = process.env, {
  hammerToken = false, timeoutMs = loadAwareTimeoutMs(GH_EXEC_TIMEOUT_MS),
} = {}) {
  return execGhWithRetry({
    execFileImpl, args, env, hammerToken, timeoutMs,
    childEnv: hammerToken ? activeEnv => activeEnv : buildGhEnv,
    retries: GH_EXEC_RETRIES,
    retryDelayMs: (err, attempt) => !err.rateLimited
      && !(hammerToken && isHammerReviewConnectRefusal(err)) && isTransientGhError(err)
      ? GH_EXEC_RETRY_BACKOFF_MS * (2 ** attempt) : null,
    maxBuffer: GH_MAX_BUFFER,
    killSignal: 'SIGKILL',
    refreshGhAuthImpl: null,
  });
}

async function execGhJson(execFileImpl, args, env) {
  const headerAware = args[0] === 'api';
  if (headerAware && args.includes('--paginate')) {
    throw new Error('execGhJson does not support `gh api --paginate` with header-aware rate-limit parsing; use an explicit page loop instead');
  }
  const effectiveArgs = headerAware ? ['api', '-i', ...args.slice(1)] : args;
  const { stdout } = await execReviewGh(execFileImpl, effectiveArgs, env).catch(err => {
    const payload = tryParseGraphqlErrorPayload(err);
    if (payload?.errors) err.graphqlErrors = payload.errors;
    throw err;
  });
  const body = headerAware ? parseGhApiHttpEnvelope(stdout).bodyText : stdout;
  return JSON.parse(String(body || 'null'));
}

async function runGraphql(execFileImpl, query, variables, env) {
  const args = ['api', 'graphql', '-f', `query=${query}`];
  for (const [key, value] of Object.entries(variables)) {
    if (value === null || value === undefined) continue;
    const flag = typeof value === 'number' ? '-F' : '-f';
    args.push(flag, `${key}=${value}`);
  }
  return execGhJson(execFileImpl, args, env);
}

async function runGraphqlWithTelemetry(execFileImpl, query, variables, {
  repo,
  prNumber,
  category,
  recordApiCallImpl,
  env,
} = {}) {
  const startedAt = Date.now();
  try {
    const result = await runGraphql(execFileImpl, query, variables, env);
    recordApiCallImpl?.({
      category,
      repo,
      prNumber,
      status: 200,
      durationMs: Date.now() - startedAt,
    });
    return result;
  } catch (err) {
    recordApiCallImpl?.({
      category,
      repo,
      prNumber,
      status: apiStatusFromError(err),
      durationMs: Date.now() - startedAt,
    });
    err.graphqlTelemetryRecorded = true;
    throw err;
  }
}

async function runAdapterRead(repo, env, action) {
  if (!resolveGitHubAdapterBin({ env })) return null;
  const credentialEnv = githubOwnerTokens.routedOwner(repo)
    ? await githubEnvForTarget(env, repo, { token: env.GITHUB_TOKEN || env.GH_TOKEN }) : env;
  await awaitThrottleIfNeeded('core', githubAdapterReadCredential(credentialEnv, repo));
  return action(credentialEnv);
}

async function paginateRest(execFileImpl, basePath, mapPage, env,
  readPage = path => execGhJson(execFileImpl, ['api', path], env)) {
  const rows = [];
  for (let page = 1; ; page += 1) {
    const separator = basePath.includes('?') ? '&' : '?';
    const data = await readPage(`${basePath}${separator}per_page=${PAGE_SIZE}&page=${page}`);
    const pageRows = mapPage(data);
    if (pageRows.length === 0) break;
    rows.push(...pageRows);
    if (pageRows.length < PAGE_SIZE) break;
  }
  return rows;
}

async function readExactReviewRest(execFileImpl, path, {
  env, fetchImpl, signal, timeout = loadAwareTimeoutMs(GH_EXEC_TIMEOUT_MS), repoCredentialResolved = false,
  stopOnConnectRefusal = false,
}) {
  let reminted = false;
  for (let attempt = 0; ;) {
    signal?.throwIfAborted();
    const ghEnv = buildGhEnv(env);
    const host = ghEnv.GH_HOST?.trim().toLowerCase() || 'github.com';
    const credentialEnv = host === 'github.com' && !repoCredentialResolved
      ? await githubEnvForTarget(env, ['api', path], { token: ghEnv.GH_TOKEN })
      : env;
    const auth = host === 'github.com'
      ? (credentialEnv === env ? ghEnv.GH_TOKEN : credentialEnv.GH_TOKEN)?.trim() : null;
    const baseUrl = host === 'github.com' ? 'https://api.github.com' : `https://${host}/api/v3`;
    let timeoutSignal;
    try {
      const token = auth || (await meteredExecFile(execFileImpl, 'gh', ['auth', 'token', '--hostname', host], {
        env: ghEnv, repoCredentialResolved: true, timeout, killSignal: 'SIGKILL', signal,
      })).stdout.trim();
      if (!token) throw new Error(`No GitHub credential available for ${host}`);
      const client = createWatcherOctokit({ auth: token });
      timeoutSignal = AbortSignal.timeout(timeout);
      const response = await client.request(`GET /${path}`, {
        baseUrl,
        request: { fetch: fetchImpl, signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal },
      });
      return response.data;
    } catch (err) {
      if (stopOnConnectRefusal && isHammerReviewConnectRefusal(err)) throw err;
      if (err.status === 401 && auth && credentialEnv !== env && !reminted) {
        // The Octokit hook invalidates the rejected owner token.
        reminted = true;
        continue;
      }
      const transient = timeoutSignal?.aborted || err.status >= 500 || isTransientGhError(err.cause ?? err);
      if (signal?.aborted || attempt >= GH_EXEC_RETRIES || isGitHubRateLimitError(err) || err.budgetDeferred || !transient) throw err;
      await delay(GH_EXEC_RETRY_BACKOFF_MS * (2 ** attempt), undefined, { signal });
      attempt += 1;
    }
  }
}

export function isHammerReviewConnectRefusal(error) {
  // Octokit wraps fetch's socket error in an HttpError with a synthetic 500.
  for (let cause = error; cause; cause = cause.cause) {
    if (cause.syscall === 'connect' && ['EPERM', 'EACCES', 'ECONNREFUSED'].includes(cause.code)) return true;
    if (cause instanceof AggregateError && cause.errors.some(isHammerReviewConnectRefusal)) return true;
  }
  // gh reports Go's dial error on stderr, including failed proxy connections.
  return /^Get "[^"\r\n]+": (?:proxyconnect tcp: )?dial tcp [^\r\n]+: connect: (?:operation not permitted|permission denied|connection refused)\s*$/im
    .test(error?.stderr || '');
}

async function fetchHammerReview(repo, prNumber, reviewId, {
  env = process.env, fetchImpl, execFileImpl = execFileAsync,
} = {}) {
  const path = `repos/${repo}/pulls/${prNumber}/reviews/${reviewId}`;
  const timeout = loadAwareTimeoutMs(15_000);
  let data;
  try {
    data = await withHammerToken((active, session) => readExactReviewRest(execFileImpl, path, {
      env: active.env, fetchImpl, timeout, repoCredentialResolved: session.managed, stopOnConnectRefusal: true,
    }), { env, hammerToken: true });
  } catch (error) {
    if (env.HQ_WORKER_NETWORK_PROFILE === 'full'
      || !(env.HTTPS_PROXY || env.https_proxy) || !isHammerReviewConnectRefusal(error)) throw error;
    // Use the same metered gh route as the other closer reads. The direct
    // request never reached GitHub, and gh inherits the launch's proxy env.
    const { stdout } = await execReviewGh(execFileImpl, ['api', path], env, {
      hammerToken: true, timeoutMs: timeout,
    });
    data = JSON.parse(stdout);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Invalid GitHub response: expected a review object');
  }
  return data;
}

async function paginateRestWithTotalCount(execFileImpl, basePath, mapPage, totalCountFromPage) {
  const rows = [];
  let expectedTotal = null;
  for (let page = 1; ; page += 1) {
    const separator = basePath.includes('?') ? '&' : '?';
    const data = await execGhJson(execFileImpl, ['api', `${basePath}${separator}per_page=${PAGE_SIZE}&page=${page}`]);
    const pageRows = mapPage(data);
    const pageTotal = Number(totalCountFromPage(data));
    if (Number.isFinite(pageTotal) && pageTotal >= 0) {
      expectedTotal = pageTotal;
    }
    if (pageRows.length === 0) break;
    rows.push(...pageRows);
    if (expectedTotal !== null && rows.length >= expectedTotal) break;
    if (expectedTotal === null && pageRows.length < PAGE_SIZE) break;
  }
  return rows;
}

async function fetchLegacyPr(execFileImpl, repo, prNumber) {
  const normalizedPrNumber = normalizePrNumber(prNumber);
  return execGhJson(execFileImpl, [
    'pr',
    'view',
    String(normalizedPrNumber),
    '--repo',
    repo,
    '--json',
    'id,number,title,body,state,mergedAt,closedAt,createdAt,updatedAt,headRefName,baseRefName,baseRefOid,headRefOid,mergeable,mergeStateStatus,author,labels',
  ]);
}

async function fetchLegacyComments(execFileImpl, repo, prNumber) {
  const normalizedPrNumber = normalizePrNumber(prNumber);
  return paginateRest(
    execFileImpl,
    `repos/${repo}/issues/${normalizedPrNumber}/comments`,
    (data) => (Array.isArray(data) ? data : []).map((comment) => ({
      id: comment?.id == null ? null : String(comment.id),
      ...(comment?.node_id ? { node_id: comment.node_id } : {}),
      author: normalizeAuthor(comment?.user),
      ...commentTrustFields(comment?.author_association, comment?.user?.type),
      body: String(comment?.body || ''),
      createdAt: comment?.created_at || null,
    })),
  );
}

async function fetchLegacyReviews(execFileImpl, repo, prNumber) {
  const normalizedPrNumber = normalizePrNumber(prNumber);
  return paginateRest(
    execFileImpl,
    `repos/${repo}/pulls/${normalizedPrNumber}/reviews`,
    (data) => (Array.isArray(data) ? data : []).map((review) => ({
      id: review?.id == null ? null : String(review.id),
      commitId: review?.commit_id || null,
      author: normalizeAuthor(review?.user),
      body: String(review?.body || ''),
      state: review?.state || null,
      submittedAt: review?.submitted_at || null,
    })),
  );
}

/**
 * Fetch the bodies of every submitted review whose `commit_id` matches
 * `headSha`, newest-first. The AMA closer uses this to reconcile its stored
 * verdict source against the LIVE latest authoritative review on the current
 * head — a completed remediation job's stored `reviewBody` can be stale
 * relative to a fresh `Request changes` review on the same head, which let the
 * closer fail-open merge #1824 / #1816. Reviews with no `submitted_at`, a
 * non-submitted state, a non-matching `commit_id`, or (when supplied) a
 * non-authoritative author are excluded. Throws on API failure so the caller can
 * fail closed.
 *
 * @returns {Promise<string[]>} review bodies on `headSha`, newest submitted first.
 */
async function fetchReviewBodiesForHead(execFileImpl, repo, prNumber, headSha, {
  authoritativeReviewerLogins = null,
  authoritativeReviewerLogin = null,
  env = process.env,
  preserveBodyBytes = false,
  fetchImpl = globalThis.fetch,
  signal,
} = {}) {
  if (!headSha) return [];
  // Accept reviews from ANY login in the trusted reviewer-bot set (anti-spoof).
  // The set carries both observed naming forms for the reviewer model. An
  // explicit-but-empty/unresolvable set fails closed. Keep the deprecated
  // singular option as a transition alias so stale callers cannot accidentally
  // disable filtering.
  const reviewerLoginCandidates = authoritativeReviewerLogins != null
    ? authoritativeReviewerLogins
    : authoritativeReviewerLogin == null
      ? null
      : [authoritativeReviewerLogin];
  const loginList = Array.isArray(reviewerLoginCandidates)
    ? reviewerLoginCandidates.map(normalizeLogin).filter(Boolean)
    : [];
  const expectedReviewerLoginSet = loginList.length ? new Set(loginList) : null;
  if (reviewerLoginCandidates != null && !expectedReviewerLoginSet) return [];
  const normalizedPrNumber = normalizePrNumber(prNumber);
  const filterSubmittedReviewForHead = (review) => {
    if (!review.submittedAt || !review.commitId || String(review.commitId) !== String(headSha)) {
      return false;
    }
    if (!SUBMITTED_REVIEW_STATES.has(String(review.state || '').toUpperCase())) {
      return false;
    }
    if (expectedReviewerLoginSet && !expectedReviewerLoginSet.has(normalizeLogin(review.author?.login))) {
      return false;
    }
    return true;
  };
  const sortNewestSubmittedFirst = (a, b) => {
    const left = String(a.submittedAt || '');
    const right = String(b.submittedAt || '');
    if (right > left) return 1;
    if (right < left) return -1;
    return 0;
  };
  try {
    // The adapter's pr-reviews command can also read through gh (pr view).
    const adapterReviews = preserveBodyBytes ? null : await runAdapterRead(repo, env, credentialEnv => readAdapterReviewBodiesForHead(repo, normalizedPrNumber, headSha, {
      execFileImpl,
      env: credentialEnv,
      reviewerLogins: loginList,
    }));
    if (Array.isArray(adapterReviews) && adapterReviews.length > 0) {
      const allAdapterReviewsVerifiable = adapterReviews.every((review) => (
        review && typeof review === 'object' && !Array.isArray(review)
      ));
      if (allAdapterReviewsVerifiable) {
        return adapterReviews
          .map((review) => ({
            ...review,
            author: normalizeAuthor(review.author),
          }))
          .filter(filterSubmittedReviewForHead)
          .sort(sortNewestSubmittedFirst)
          .map((review) => review.body);
      }
    }
  } catch {
    // Optional adapter failed or returned malformed data; preserve the existing
    // fail-closed legacy read contract by falling through to the old reader.
  }
  const reviews = await paginateRest(
    execFileImpl,
    `repos/${repo}/pulls/${normalizedPrNumber}/reviews`,
    (data) => (Array.isArray(data) ? data : []).map((review) => ({
      author: normalizeAuthor(review?.user),
      body: String(review?.body || ''),
      state: review?.state || null,
      submittedAt: review?.submitted_at || null,
      commitId: review?.commit_id || null,
    })),
    undefined,
    // gh api sanitizes control characters in JSON before writing stdout.
    preserveBodyBytes ? async path => {
      const data = await readExactReviewRest(execFileImpl, path, { env, fetchImpl, signal });
      if (!Array.isArray(data)) throw new Error('GitHub review list response must be an array');
      return data;
    } : undefined,
  );
  return reviews
    .filter(filterSubmittedReviewForHead)
    .sort(sortNewestSubmittedFirst)
    .map((review) => review.body);
}

/**
 * Fetch the authoritative submitted reviews whose per-review `commit_id` equals
 * `headSha`, newest-first, returning full descriptors (crucially the review
 * `id`) rather than bodies. This is the load-bearing signal for the
 * reviewed-head dispatch dedup gate: a head is ALREADY-REVIEWED iff a completed
 * review from a trusted reviewer login exists on that exact commit. Unlike
 * `fetchReviewBodiesForHead` (which drops everything but the body), the dedup
 * gate needs the review id for its skip-audit line, so this reads the canonical
 * REST reviews list where `id` + `commit_id` are always present.
 *
 * The anti-spoof login filter mirrors `fetchReviewBodiesForHead`: an explicit
 * reviewer-login set that is empty/unresolvable fails closed (returns `[]`),
 * while `null`/undefined disables the filter. Throws on API failure so the
 * caller can decide its own fail-open/closed policy.
 *
 * @returns {Promise<Array<{id, commitId, state, submittedAt, author, body}>>}
 */
async function fetchSubmittedReviewsForHead(execFileImpl, repo, prNumber, headSha, {
  authoritativeReviewerLogins = null,
  authoritativeReviewerLogin = null,
} = {}) {
  if (!headSha) return [];
  const reviewerLoginCandidates = authoritativeReviewerLogins != null
    ? authoritativeReviewerLogins
    : authoritativeReviewerLogin == null
      ? null
      : [authoritativeReviewerLogin];
  const loginList = Array.isArray(reviewerLoginCandidates)
    ? reviewerLoginCandidates.map(normalizeLogin).filter(Boolean)
    : [];
  const expectedReviewerLoginSet = loginList.length ? new Set(loginList) : null;
  if (reviewerLoginCandidates != null && !expectedReviewerLoginSet) return [];
  const normalizedPrNumber = normalizePrNumber(prNumber);
  const matchesHead = (review) => {
    if (!review.submittedAt || !review.commitId || String(review.commitId) !== String(headSha)) {
      return false;
    }
    if (!SUBMITTED_REVIEW_STATES.has(String(review.state || '').toUpperCase())) {
      return false;
    }
    if (expectedReviewerLoginSet && !expectedReviewerLoginSet.has(normalizeLogin(review.author?.login))) {
      return false;
    }
    return true;
  };
  const sortNewestSubmittedFirst = (a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt));
  const reviews = await paginateRest(
    execFileImpl,
    `repos/${repo}/pulls/${normalizedPrNumber}/reviews`,
    (data) => (Array.isArray(data) ? data : []).map((review) => ({
      id: review?.id == null ? null : String(review.id),
      author: normalizeAuthor(review?.user),
      body: String(review?.body || ''),
      state: review?.state || null,
      submittedAt: review?.submitted_at || null,
      commitId: review?.commit_id || null,
    })),
  );
  return reviews.filter(matchesHead).sort(sortNewestSubmittedFirst);
}

async function fetchSubmittedReviewsForPr(execFileImpl, repo, prNumber, {
  authoritativeReviewerLogins = null,
  authoritativeReviewerLogin = null,
} = {}) {
  const reviewerLoginCandidates = authoritativeReviewerLogins != null
    ? authoritativeReviewerLogins
    : authoritativeReviewerLogin == null
      ? null
      : [authoritativeReviewerLogin];
  const loginList = Array.isArray(reviewerLoginCandidates)
    ? reviewerLoginCandidates.map(normalizeLogin).filter(Boolean)
    : [];
  const expectedReviewerLoginSet = loginList.length ? new Set(loginList) : null;
  if (reviewerLoginCandidates != null && !expectedReviewerLoginSet) return [];
  const normalizedPrNumber = normalizePrNumber(prNumber);
  const matchesReview = (review) => {
    if (!review.id || !review.submittedAt) {
      return false;
    }
    if (!SUBMITTED_REVIEW_STATES.has(String(review.state || '').toUpperCase())) {
      return false;
    }
    if (expectedReviewerLoginSet && !expectedReviewerLoginSet.has(normalizeLogin(review.author?.login))) {
      return false;
    }
    return true;
  };
  const sortNewestSubmittedFirst = (a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt));
  const reviews = await paginateRest(
    execFileImpl,
    `repos/${repo}/pulls/${normalizedPrNumber}/reviews`,
    (data) => (Array.isArray(data) ? data : []).map((review) => ({
      id: review?.id == null ? null : String(review.id),
      author: normalizeAuthor(review?.user),
      body: String(review?.body || ''),
      state: review?.state || null,
      submittedAt: review?.submitted_at || null,
      commitId: review?.commit_id || null,
    })),
  );
  return reviews.filter(matchesReview).sort(sortNewestSubmittedFirst);
}

function hasNewerApprovalFromSameAuthor(review, reviews) {
  const author = normalizeLogin(review.author?.login);
  if (!author) return false;
  const submittedAt = String(review.submittedAt || '');
  return reviews.some((candidate) => (
    normalizeLogin(candidate.author?.login) === author &&
    String(candidate.state || '').toUpperCase() === 'APPROVED' &&
    String(candidate.submittedAt || '') > submittedAt
  ));
}

function standingChangesRequestedReviews(reviews) {
  if (!Array.isArray(reviews)) return [];
  return reviews.filter((review) => (
    review?.id &&
    String(review.state || '').toUpperCase() === 'CHANGES_REQUESTED' &&
    !hasNewerApprovalFromSameAuthor(review, reviews)
  ));
}

/**
 * Partition standing `CHANGES_REQUESTED` reviews by whether the head they judged
 * is STRICTLY SUPERSEDED by `currentHeadSha`.
 *
 * SVD-02 safety primitive. A verdict whose `commit_id` EQUALS the current head is
 * a LIVE finding against the code that is about to merge — it is never stale and
 * must never be dismissed on supersession grounds. A verdict with no resolvable
 * `commit_id` cannot be PROVEN superseded, so it is retained too (fail closed).
 * Only a verdict judged at a different, concrete commit is superseded.
 *
 * @param {Array<object>} standing  Standing CHANGES_REQUESTED reviews.
 * @param {string} currentHeadSha   The live head the PR would merge at.
 * @returns {{superseded: Array<object>, retainedAtHead: Array<object>}}
 */
function partitionStandingReviewsBySupersededHead(standing, currentHeadSha) {
  const head = String(currentHeadSha || '').trim();
  const superseded = [];
  const retainedAtHead = [];
  for (const review of Array.isArray(standing) ? standing : []) {
    const judgedHead = String(review?.commitId || review?.commit_id || '').trim();
    if (judgedHead && head && judgedHead !== head) superseded.push(review);
    else retainedAtHead.push(review);
  }
  return { superseded, retainedAtHead };
}

async function dismissStandingChangesRequestedReviewsForHead(execFileImpl, repo, prNumber, headSha, {
  authoritativeReviewerLogins = null,
  authoritativeReviewerLogin = null,
  message,
  requireSupersededCommitId = null,
  env = process.env,
  execGhWithRetryImpl = execGhWithRetry,
  recordApiCallImpl = recordApiCall,
} = {}) {
  const normalizedPrNumber = normalizePrNumber(prNumber);
  if (!headSha) return { dismissed: [], standing: [], attempted: 0, retainedAtHead: [] };
  // A clean exact-head COMMENTED review is our authority to clear stale reviewer
  // blocks, but GitHub's merge decision still counts older-head Request changes
  // until they are explicitly dismissed.
  const reviews = await fetchSubmittedReviewsForPr(execFileImpl, repo, normalizedPrNumber, {
    authoritativeReviewerLogins,
    authoritativeReviewerLogin,
  });
  const allStanding = standingChangesRequestedReviews(reviews);
  // SVD-02 — when the caller's authority is "this head carries a validated HAM
  // terminal remediation", it may only clear verdicts judged at a STRICTLY
  // SUPERSEDED commit. Anything at (or unprovable against) the current head is a
  // live finding and stays.
  const supersededOnly = String(requireSupersededCommitId || '').trim();
  const { superseded, retainedAtHead } = supersededOnly
    ? partitionStandingReviewsBySupersededHead(allStanding, supersededOnly)
    : { superseded: allStanding, retainedAtHead: [] };
  const standing = superseded;
  const resolveDismissalMessage = typeof message === 'function'
    ? (review) => String(message(review) || '').trim()
      || 'Dismissed by AMA merge authority: reviewer findings were remediated/resolved for this head.'
    : () => String(message || '').trim()
      || 'Dismissed by AMA merge authority: reviewer findings were remediated/resolved for this head.';
  const dismissed = [];
  const dismissalEnv = buildGhEnv(env);
  if (dismissalEnv.GH_TOKEN) {
    delete dismissalEnv.GITHUB_TOKEN;
  }
  for (const review of standing) {
    const startedAt = Date.now();
    try {
      await execGhWithRetryImpl({
        execFileImpl,
        args: [
          'api',
          '-X',
          'PUT',
          `repos/${repo}/pulls/${normalizedPrNumber}/reviews/${review.id}/dismissals`,
          '-f',
          `message=${resolveDismissalMessage(review)}`,
        ],
        env: dismissalEnv,
      });
      recordApiCallImpl?.({
        category: 'review_dismissal',
        repo,
        prNumber: normalizedPrNumber,
        status: 200,
        durationMs: Date.now() - startedAt,
      });
      dismissed.push(review);
    } catch (err) {
      recordApiCallImpl?.({
        category: 'review_dismissal',
        repo,
        prNumber: normalizedPrNumber,
        status: apiStatusFromError(err),
        durationMs: Date.now() - startedAt,
      });
      err.review = review;
      err.dismissed = dismissed;
      err.standing = standing;
      err.retainedAtHead = retainedAtHead;
      throw err;
    }
  }
  return {
    dismissed,
    standing,
    attempted: standing.length,
    retainedAtHead,
  };
}

async function fetchLegacyChecks(execFileImpl, repo, headRefOid) {
  if (!headRefOid) return [];
  const checkRuns = await paginateRestWithTotalCount(
    execFileImpl,
    `repos/${repo}/commits/${headRefOid}/check-runs`,
    (data) => (Array.isArray(data?.check_runs) ? data.check_runs : []).map((checkRun) => ({
      name: String(checkRun?.name || '').trim() || null,
      conclusion: checkRun?.conclusion || checkRun?.status || null,
      completedAt: checkRun?.completed_at || null,
    })),
    (data) => data?.total_count,
  );
  const statuses = await paginateRest(
    execFileImpl,
    `repos/${repo}/commits/${headRefOid}/status`,
    (data) => (Array.isArray(data?.statuses) ? data.statuses : []).map((status) => ({
      name: String(status?.context || '').trim() || null,
      conclusion: status?.state || null,
      completedAt: status?.updated_at || status?.created_at || null,
    })),
  );
  const byName = new Map();
  for (const check of checkRuns) {
    if (check?.name) byName.set(check.name, check);
  }
  for (const status of statuses) {
    if (status?.name && !byName.has(status.name)) byName.set(status.name, status);
  }
  return [...byName.values()];
}

async function fetchLegacyHeadAndState(execFileImpl, repo, prNumber, { withLabels = true, env } = {}) {
  const normalizedPrNumber = normalizePrNumber(prNumber);
  const pr = await execGhJson(execFileImpl, [
    'api',
    `repos/${repo}/pulls/${normalizedPrNumber}`,
  ], env);
  const labels = withLabels
    ? await paginateRest(
      execFileImpl,
      `repos/${repo}/issues/${normalizedPrNumber}/labels`,
      (data) => normalizeLabels(Array.isArray(data) ? data : []),
      env,
    )
    : [];
  return {
    ...normalizeHeadAndStateShape({
      state: pr?.state,
      mergedAt: pr?.merged_at,
      closedAt: pr?.closed_at,
      headRefOid: pr?.head?.sha,
      author: pr?.user,
      labels,
    }),
  };
}

async function fetchLegacyWithTelemetry(repo, prNumber, {
  execFileImpl,
  recordApiCallImpl,
} = {}) {
  const normalizedPrNumber = normalizePrNumber(prNumber);
  async function withLegacyTelemetry(category, action) {
    const startedAt = Date.now();
    try {
      const result = await action();
      recordApiCallImpl({
        category,
        repo,
        prNumber: normalizedPrNumber,
        status: 200,
        durationMs: Date.now() - startedAt,
      });
      return result;
    } catch (err) {
      recordApiCallImpl({
        category,
        repo,
        prNumber: normalizedPrNumber,
        status: apiStatusFromError(err),
        durationMs: Date.now() - startedAt,
      });
      throw err;
    }
  }

  const pr = await withLegacyTelemetry('pr_view', () => fetchLegacyPr(execFileImpl, repo, normalizedPrNumber));
  const comments = await withLegacyTelemetry('comments_list', () => fetchLegacyComments(execFileImpl, repo, normalizedPrNumber));
  const reviews = await withLegacyTelemetry('reviews_list', () => fetchLegacyReviews(execFileImpl, repo, normalizedPrNumber));
  const checks = await withLegacyTelemetry('checks_list', () => fetchLegacyChecks(execFileImpl, repo, pr?.headRefOid || null));

  return normalizeRollup(pr, { comments, reviews, checks });
}

async function fetchLegacyReviewContextWithTelemetry(repo, prNumber, {
  execFileImpl,
  recordApiCallImpl,
} = {}) {
  const normalizedPrNumber = normalizePrNumber(prNumber);
  async function withLegacyTelemetry(category, action) {
    const startedAt = Date.now();
    try {
      const result = await action();
      recordApiCallImpl({
        category,
        repo,
        prNumber: normalizedPrNumber,
        status: 200,
        durationMs: Date.now() - startedAt,
      });
      return result;
    } catch (err) {
      recordApiCallImpl({
        category,
        repo,
        prNumber: normalizedPrNumber,
        status: apiStatusFromError(err),
        durationMs: Date.now() - startedAt,
      });
      throw err;
    }
  }

  const pr = await withLegacyTelemetry('pr_view', () => fetchLegacyPr(execFileImpl, repo, normalizedPrNumber));
  const comments = await withLegacyTelemetry('comments_list', () => fetchLegacyComments(execFileImpl, repo, normalizedPrNumber));
  return normalizeRollup(pr, { labels: [], comments });
}

function describeGraphqlErrorTypes(payload) {
  const errors = Array.isArray(payload?.errors) ? payload.errors : [];
  const types = errors
    .map((entry) => entry?.type || entry?.extensions?.type || entry?.extensions?.code || entry?.code)
    .map((value) => String(value || '').trim())
    .filter(Boolean);
  return types.length ? `; error types: ${[...new Set(types)].join(', ')}` : '';
}

function extractGraphqlPr(payload) {
  const repository = payload?.data?.repository || payload?.repository || null;
  const suffix = describeGraphqlErrorTypes(payload);
  if (!payload || (!payload.data && !payload.repository)) {
    const err = new Error(`GitHub GraphQL payload missing${suffix}`);
    err.code = 'graphql_payload_missing';
    throw err;
  }
  if (!repository) {
    const err = new Error(`GitHub GraphQL repository payload missing${suffix}`);
    err.code = 'graphql_repository_missing';
    throw err;
  }
  if (!repository.pullRequest) {
    const err = new Error(`GitHub GraphQL pullRequest payload missing${suffix}`);
    err.code = 'graphql_pull_request_missing';
    throw err;
  }
  return repository.pullRequest;
}

function extractGraphqlRepository(payload) {
  return payload?.data?.repository || payload?.repository || null;
}

function extractGraphqlCommitObject(payload) {
  return extractGraphqlRepository(payload)?.object || null;
}

function extractChecksConnection(pr) {
  return pr?.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts || null;
}

function extractChecksConnectionFromCommitObject(payload) {
  return extractGraphqlCommitObject(payload)?.statusCheckRollup?.contexts || null;
}

function extractLabelsConnection(pr) {
  return pr?.labels || null;
}

function appendGraphqlPage(target, nodes, normalize) {
  for (const node of nodes || []) {
    const normalized = normalize(node);
    if (normalized) target.push(normalized);
  }
}

function tryParseJson(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function tryParseGraphqlErrorPayload(err) {
  const candidates = [
    err?.stdout,
    err?.stderr,
    err?.cause?.stdout,
    err?.cause?.stderr,
  ];
  for (const candidate of candidates) {
    if (String(candidate || '').trim() && !tryParseJson(candidate)) {
      err.graphqlErrorPayloadParseFailed = true;
    }
    const parsed = tryParseJson(candidate);
    if (parsed?.errors) return parsed;
  }
  return null;
}

function isStructuredComplexityType(value) {
  const type = String(value || '').trim().toUpperCase();
  return GRAPHQL_COMPLEXITY_ERROR_TYPES.has(type);
}

function isRateLimitErrorType(value) {
  const type = String(value || '').trim().toUpperCase();
  return type === 'RATE_LIMITED' || type === 'RESOURCE_NOT_ACCESSIBLE';
}

let warnedRegexComplexityFallback = false;

function graphqlStatusFromError(err) {
  const status = Number(
    err?.status ??
    err?.response?.status ??
    graphqlStatusFromText(err?.stderr) ??
    graphqlStatusFromText(err?.stdout) ??
    graphqlStatusFromText(err?.cause?.stderr) ??
    graphqlStatusFromText(err?.cause?.stdout)
  );
  return Number.isFinite(status) ? Math.trunc(status) : null;
}

function graphqlStatusFromText(value) {
  const match = String(value || '').match(/\bHTTP\s+([1-5][0-9]{2})\b/i);
  return match ? Number(match[1]) : null;
}

function warnRegexComplexityFallbackOnce() {
  if (warnedRegexComplexityFallback) return;
  warnedRegexComplexityFallback = true;
  console.warn('[github-api] WARN: falling back to GraphQL complexity regex detection because gh did not return structured GraphQL errors');
}

function isGraphqlComplexityError(err) {
  const errors = Array.isArray(err?.graphqlErrors) ? err.graphqlErrors : [];
  for (const entry of errors) {
    const typeCandidates = [
      entry?.type,
      entry?.extensions?.type,
      entry?.extensions?.code,
      entry?.code,
    ];
    if (typeCandidates.some(isRateLimitErrorType)) {
      return false;
    }
    if (typeCandidates.some(isStructuredComplexityType)) {
      return true;
    }
  }
  const message = String(err?.message || '');
  if (/\brate[-_ ]?limit(?:ed)?\b/i.test(message)) return false;
  const status = graphqlStatusFromError(err);
  const explicitGraphqlFailure = status !== null && status >= 400 && status <= 599;
  if (explicitGraphqlFailure && GRAPHQL_COMPLEXITY_PATTERN.test(message)) {
    if (err?.graphqlErrorPayloadParseFailed || err?.stderr) {
      warnRegexComplexityFallbackOnce();
    }
    return true;
  }
  return false;
}

function isGraphqlRollupDisabled(env = process.env) {
  return env.GHO_DISABLE_GRAPHQL_ROLLUP === '1';
}

function assertGraphqlCursorProgress({ connectionName, page, after, nextAfter }) {
  if (!nextAfter) {
    throw new Error(`GraphQL ${connectionName} pagination did not return an endCursor on page ${page}`);
  }
  if (after && nextAfter === after) {
    throw new Error(`GraphQL ${connectionName} pagination cursor did not advance on page ${page}`);
  }
}

async function fetchGraphqlConnectionPages(repo, prNumber, {
  execFileImpl,
  query,
  firstVariable,
  afterVariable,
  startAfter = null,
  extractConnection,
  normalize,
  connectionName = firstVariable,
  extraVariables = {},
  recordApiCallImpl,
  telemetryCategory = 'graphql_pr_rollup',
  env,
} = {}) {
  const { owner, repo: repoName } = splitRepo(repo);
  const normalizedPrNumber = normalizePrNumber(prNumber);
  const items = [];
  let after = startAfter;
  let hasNextPage = true;
  let page = 0;
  while (hasNextPage) {
    page += 1;
    if (page > MAX_GRAPHQL_CONNECTION_PAGES) {
      console.warn(
        `[github-api] WARN: GraphQL ${connectionName} pagination exceeded ${MAX_GRAPHQL_CONNECTION_PAGES} pages for ${repo}#${normalizedPrNumber}; returning partial results with truncated=true`
      );
      markGraphqlTruncated(items, connectionName);
      break;
    }
    const payload = await runGraphqlWithTelemetry(execFileImpl, query, {
      owner,
      repo: repoName,
      prNumber: normalizedPrNumber,
      ...extraVariables,
      [firstVariable]: PAGE_SIZE,
      [afterVariable]: after,
    }, {
      repo,
      prNumber: normalizedPrNumber,
      category: telemetryCategory,
      recordApiCallImpl,
      env,
    });
    const pr = payload?.data?.repository?.pullRequest || payload?.repository?.pullRequest || null;
    const connection = extractConnection(pr, payload);
    appendGraphqlPage(items, connection?.nodes, normalize);
    hasNextPage = Boolean(connection?.pageInfo?.hasNextPage);
    const nextAfter = connection?.pageInfo?.endCursor || null;
    if (hasNextPage) {
      assertGraphqlCursorProgress({ connectionName, page, after, nextAfter });
      after = nextAfter;
    }
  }
  return items;
}

async function fetchGraphqlLabelPages(repo, prNumber, {
  execFileImpl,
  startAfter = null,
  recordApiCallImpl,
  telemetryCategory = 'graphql_pr_rollup',
  env,
} = {}) {
  return fetchGraphqlConnectionPages(repo, prNumber, {
    execFileImpl,
    query: GRAPHQL_LABELS_ONLY_QUERY,
    firstVariable: 'labelsFirst',
    afterVariable: 'labelsAfter',
    startAfter,
    extractConnection: extractLabelsConnection,
    normalize: normalizeLabel,
    connectionName: 'labels',
    recordApiCallImpl,
    telemetryCategory,
    env,
  });
}

async function fetchGraphqlCheckPages(repo, prNumber, headRefOid, {
  execFileImpl,
  startAfter = null,
  recordApiCallImpl,
  telemetryCategory = 'graphql_pr_rollup',
} = {}) {
  if (!headRefOid) return [];
  return fetchGraphqlConnectionPages(repo, prNumber, {
    execFileImpl,
    query: GRAPHQL_CHECKS_ONLY_QUERY,
    firstVariable: 'checksFirst',
    afterVariable: 'checksAfter',
    startAfter,
    extractConnection: (_pr, payload) => extractChecksConnectionFromCommitObject(payload),
    normalize: normalizeCheck,
    connectionName: 'checks',
    extraVariables: { headRefOid },
    recordApiCallImpl,
    telemetryCategory,
  });
}

async function fetchGraphqlRollupMultiplexed(repo, prNumber, {
  execFileImpl,
  recordApiCallImpl,
} = {}) {
  const { owner, repo: repoName } = splitRepo(repo);
  const normalizedPrNumber = normalizePrNumber(prNumber);
  const comments = [];
  const reviews = [];
  const checks = [];
  const payload = await runGraphqlWithTelemetry(execFileImpl, GRAPHQL_ROLLUP_QUERY, {
    owner,
    repo: repoName,
    prNumber: normalizedPrNumber,
    commentsFirst: PAGE_SIZE,
    commentsAfter: null,
    reviewsFirst: PAGE_SIZE,
    reviewsAfter: null,
    checksFirst: PAGE_SIZE,
    checksAfter: null,
  }, {
    repo,
    prNumber: normalizedPrNumber,
    category: 'graphql_pr_rollup',
    recordApiCallImpl,
  });
  const pr = extractGraphqlPr(payload);
  const labels = normalizeLabels(pr?.labels);

  appendGraphqlPage(comments, pr?.comments?.nodes, normalizeComment);
  appendGraphqlPage(reviews, pr?.reviews?.nodes, normalizeReview);
  appendGraphqlPage(checks, extractChecksConnection(pr)?.nodes, normalizeCheck);

  if (pr?.labels?.pageInfo?.hasNextPage) {
    appendGraphqlItemsPreservingTruncation(labels, await fetchGraphqlLabelPages(repo, normalizedPrNumber, {
      execFileImpl,
      startAfter: pr?.labels?.pageInfo?.endCursor || null,
      recordApiCallImpl,
      telemetryCategory: 'graphql_pr_rollup',
    }), 'labels');
  }
  if (pr?.comments?.pageInfo?.hasNextPage) {
    appendGraphqlItemsPreservingTruncation(comments, await fetchGraphqlConnectionPages(repo, normalizedPrNumber, {
      execFileImpl,
      query: GRAPHQL_COMMENTS_ONLY_QUERY,
      firstVariable: 'commentsFirst',
      afterVariable: 'commentsAfter',
      startAfter: pr?.comments?.pageInfo?.endCursor || null,
      extractConnection: (value) => value?.comments,
      normalize: normalizeComment,
      connectionName: 'comments',
      recordApiCallImpl,
      telemetryCategory: 'graphql_pr_rollup',
    }), 'comments');
  }
  if (pr?.reviews?.pageInfo?.hasNextPage) {
    appendGraphqlItemsPreservingTruncation(reviews, await fetchGraphqlConnectionPages(repo, normalizedPrNumber, {
      execFileImpl,
      query: GRAPHQL_REVIEWS_ONLY_QUERY,
      firstVariable: 'reviewsFirst',
      afterVariable: 'reviewsAfter',
      startAfter: pr?.reviews?.pageInfo?.endCursor || null,
      extractConnection: (value) => value?.reviews,
      normalize: normalizeReview,
      connectionName: 'reviews',
      recordApiCallImpl,
      telemetryCategory: 'graphql_pr_rollup',
    }), 'reviews');
  }
  if (extractChecksConnection(pr)?.pageInfo?.hasNextPage) {
    appendGraphqlItemsPreservingTruncation(checks, await fetchGraphqlCheckPages(repo, normalizedPrNumber, pr?.headRefOid || null, {
      execFileImpl,
      startAfter: extractChecksConnection(pr)?.pageInfo?.endCursor || null,
      recordApiCallImpl,
      telemetryCategory: 'graphql_pr_rollup',
    }), 'checks');
  }

  return normalizeRollup(pr, { labels, comments, reviews, checks });
}

async function fetchGraphqlRollupPerList(repo, prNumber, {
  execFileImpl,
  recordApiCallImpl,
} = {}) {
  const { owner, repo: repoName } = splitRepo(repo);
  const normalizedPrNumber = normalizePrNumber(prNumber);
  const initial = await runGraphqlWithTelemetry(execFileImpl, GRAPHQL_PR_METADATA_QUERY, {
    owner,
    repo: repoName,
    prNumber: normalizedPrNumber,
  }, {
    repo,
    prNumber: normalizedPrNumber,
    category: 'graphql_pr_rollup',
    recordApiCallImpl,
  });
  const pr = extractGraphqlPr(initial);
  const labels = normalizeLabels(pr?.labels);
  if (pr?.labels?.pageInfo?.hasNextPage) {
    appendGraphqlItemsPreservingTruncation(labels, await fetchGraphqlLabelPages(repo, normalizedPrNumber, {
      execFileImpl,
      startAfter: pr?.labels?.pageInfo?.endCursor || null,
      recordApiCallImpl,
      telemetryCategory: 'graphql_pr_rollup',
    }), 'labels');
  }
  const comments = await fetchGraphqlConnectionPages(repo, normalizedPrNumber, {
    execFileImpl,
    query: GRAPHQL_COMMENTS_ONLY_QUERY,
    firstVariable: 'commentsFirst',
    afterVariable: 'commentsAfter',
    extractConnection: (value) => value?.comments,
    normalize: normalizeComment,
    connectionName: 'comments',
    recordApiCallImpl,
    telemetryCategory: 'graphql_pr_rollup',
  });
  const reviews = await fetchGraphqlConnectionPages(repo, normalizedPrNumber, {
    execFileImpl,
    query: GRAPHQL_REVIEWS_ONLY_QUERY,
    firstVariable: 'reviewsFirst',
    afterVariable: 'reviewsAfter',
    extractConnection: (value) => value?.reviews,
    normalize: normalizeReview,
    connectionName: 'reviews',
    recordApiCallImpl,
    telemetryCategory: 'graphql_pr_rollup',
  });
  const checks = await fetchGraphqlCheckPages(repo, normalizedPrNumber, pr?.headRefOid || null, {
    execFileImpl,
    recordApiCallImpl,
    telemetryCategory: 'graphql_pr_rollup',
  });

  return normalizeRollup(pr, { labels, comments, reviews, checks });
}

async function fetchGraphqlReviewContext(repo, prNumber, {
  execFileImpl,
  recordApiCallImpl,
} = {}) {
  const { owner, repo: repoName } = splitRepo(repo);
  const normalizedPrNumber = normalizePrNumber(prNumber);
  const comments = [];
  let after = null;
  let hasNextPage = true;
  let page = 0;
  let pr = null;
  while (hasNextPage) {
    page += 1;
    if (page > MAX_GRAPHQL_CONNECTION_PAGES) {
      console.warn(
        `[github-api] WARN: GraphQL review-context comments pagination exceeded ${MAX_GRAPHQL_CONNECTION_PAGES} pages for ${repo}#${normalizedPrNumber}; returning partial results with truncated=true`
      );
      markGraphqlTruncated(comments, 'comments');
      break;
    }
    const payload = await runGraphqlWithTelemetry(execFileImpl, GRAPHQL_REVIEW_CONTEXT_QUERY, {
      owner,
      repo: repoName,
      prNumber: normalizedPrNumber,
      commentsFirst: PAGE_SIZE,
      commentsAfter: after,
    }, {
      repo,
      prNumber: normalizedPrNumber,
      category: 'pr_review_context',
      recordApiCallImpl,
    });
    pr = extractGraphqlPr(payload);
    const connection = pr?.comments || null;
    appendGraphqlPage(comments, connection?.nodes, normalizeComment);
    hasNextPage = Boolean(connection?.pageInfo?.hasNextPage);
    const nextAfter = connection?.pageInfo?.endCursor || null;
    if (hasNextPage) {
      assertGraphqlCursorProgress({
        connectionName: 'review-context comments',
        page,
        after,
        nextAfter,
      });
      after = nextAfter;
    }
  }
  return normalizeRollup(pr, { labels: [], comments });
}

async function fetchPullRequestHeadAndState(repo, prNumber, {
  execFileImpl = execFileAsync,
  recordApiCallImpl = recordApiCall,
  withLabels = true,
  env = process.env,
} = {}) {
  const { owner, repo: repoName } = splitRepo(repo);
  const normalizedPrNumber = normalizePrNumber(prNumber);
  // Label completeness and historical closure timestamps still need the native reader.
  if (!withLabels && !isGraphqlRollupDisabled(env)) {
    const adapterResult = await readAdapterHeadAndState(repo, normalizedPrNumber, { execFileImpl, env });
    if (adapterResult && adapterResult.state.toUpperCase() !== 'CLOSED') {
      return normalizeHeadAndStateShape({
        state: adapterResult.state,
        headRefOid: adapterResult.headRefOid,
        author: adapterResult.author,
        mergedAt: adapterResult.merged_at,
        closedAt: adapterResult.merged_at,
      });
    }
  }
  const readRest = async () => {
    const startedAt = Date.now();
    try {
      const result = await fetchLegacyHeadAndState(execFileImpl, repo, normalizedPrNumber, { withLabels, env });
      recordApiCallImpl({
        category: 'pr_head_state',
        repo,
        prNumber: normalizedPrNumber,
        status: 200,
        durationMs: Date.now() - startedAt,
      });
      return result;
    } catch (err) {
      recordApiCallImpl({
        category: 'pr_head_state',
        repo,
        prNumber: normalizedPrNumber,
        status: apiStatusFromError(err),
        durationMs: Date.now() - startedAt,
      });
      throw err;
    }
  };
  if (isGraphqlRollupDisabled(env)) return readRest();

  try {
    const payload = await runGraphqlWithTelemetry(execFileImpl, withLabels ? GRAPHQL_PR_HEAD_STATE_QUERY : GRAPHQL_PR_HEAD_ONLY_QUERY, {
        owner,
        repo: repoName,
        prNumber: normalizedPrNumber,
      }, {
        repo,
        prNumber: normalizedPrNumber,
        category: 'pr_head_state',
        recordApiCallImpl,
        env,
      });
    const pr = extractGraphqlPr(payload);
    const labels = withLabels ? normalizeLabels(pr?.labels) : [];
    if (withLabels && pr?.labels?.pageInfo?.hasNextPage) {
      appendGraphqlItemsPreservingTruncation(labels, await fetchGraphqlLabelPages(repo, normalizedPrNumber, {
        execFileImpl,
        startAfter: pr?.labels?.pageInfo?.endCursor || null,
        recordApiCallImpl,
        telemetryCategory: 'pr_head_state',
        env,
      }), 'labels');
    }
    return normalizeHeadAndStateShape({
      state: pr?.state,
      mergedAt: pr?.mergedAt,
      closedAt: pr?.closedAt,
      headRefOid: pr?.headRefOid,
      author: pr?.author,
      labels,
      truncatedConnections: labels.graphqlTruncated ? labels.graphqlTruncatedConnections : [],
    });
  } catch {
    // A failed posting-time GraphQL read must not erase a live
    // approval when REST can still read the current head and all labels.
    // Never reuse dispatch/context labels; a failed REST read still throws.
    return readRest();
  }
}

async function fetchPullRequestRollup(repo, prNumber, {
  execFileImpl = execFileAsync,
  recordApiCallImpl = recordApiCall,
} = {}) {
  const normalizedPrNumber = normalizePrNumber(prNumber);
  if (isGraphqlRollupDisabled()) {
    return fetchLegacyWithTelemetry(repo, normalizedPrNumber, { execFileImpl, recordApiCallImpl });
  }

  const startedAt = Date.now();
  try {
    let result;
    try {
      result = await fetchGraphqlRollupMultiplexed(repo, normalizedPrNumber, { execFileImpl, recordApiCallImpl });
    } catch (err) {
      if (!isGraphqlComplexityError(err)) throw err;
      result = await fetchGraphqlRollupPerList(repo, normalizedPrNumber, { execFileImpl, recordApiCallImpl });
    }
    // Transient-empty statusCheckRollup guard (RCA 2026-08-13, PR #5324): the
    // GraphQL statusCheckRollup can lag right after a remediation head push and
    // return zero contexts while the REST check-runs/status API for the same
    // head is already populated. An empty `checks` set makes the terminal HAM
    // merge gate fail-close on a green PR ("required checks missing/unchecked").
    // Cross-check REST on empty before returning; if REST also finds nothing,
    // the genuinely-empty set stands (fail-closed for a checkless PR is correct).
    if (Array.isArray(result?.checks) && result.checks.length === 0 && result?.headRefOid) {
      const restChecks = await fetchLegacyChecks(execFileImpl, repo, result.headRefOid);
      if (restChecks.length > 0) {
        console.warn(
          `[github-api] WARN: GraphQL statusCheckRollup returned 0 checks for ${repo}#${normalizedPrNumber} @ ${result.headRefOid}; REST cross-check found ${restChecks.length} — using REST (transient-empty-rollup guard)`,
        );
        result = { ...result, checks: restChecks };
      }
    }
    return result;
  } catch (err) {
    if (!err?.graphqlTelemetryRecorded) recordApiCallImpl({
      category: 'graphql_pr_rollup',
      repo,
      prNumber: normalizedPrNumber,
      status: apiStatusFromError(err),
      durationMs: Date.now() - startedAt,
    });
    throw err;
  }
}

async function fetchPullRequestReviewContext(repo, prNumber, {
  execFileImpl = execFileAsync,
  recordApiCallImpl = recordApiCall,
  env = process.env,
} = {}) {
  const normalizedPrNumber = normalizePrNumber(prNumber);
  try {
    const adapterResult = await runAdapterRead(repo, env, credentialEnv => readAdapterReviewContext(repo, normalizedPrNumber, {
      execFileImpl,
      env: credentialEnv,
    }));
    if (adapterResult) {
      return normalizeAdapterReviewContext(adapterResult);
    }
  } catch {
    // Optional adapter failed or returned malformed data; preserve fallback.
  }
  if (isGraphqlRollupDisabled()) {
    return fetchLegacyReviewContextWithTelemetry(repo, normalizedPrNumber, { execFileImpl, recordApiCallImpl });
  }
  return fetchGraphqlReviewContext(repo, normalizedPrNumber, { execFileImpl, recordApiCallImpl });
}

async function fetchPullRequestCommitSubjects(repo, prNumber, {
  execFileImpl = execFileAsync,
  recordApiCallImpl = recordApiCall,
  limit = 5,
  includeRevisions = false,
} = {}) {
  const normalizedPrNumber = normalizePrNumber(prNumber);
  const normalizedLimit = Number(limit);
  const commitLast = Number.isInteger(normalizedLimit) && normalizedLimit > 0
    ? Math.min(normalizedLimit, PAGE_SIZE)
    : 5;
  const { owner, repo: repoName } = splitRepo(repo);
  try {
    const payload = await runGraphqlWithTelemetry(execFileImpl, GRAPHQL_PR_COMMIT_SUBJECTS_QUERY, {
      owner,
      repo: repoName,
      prNumber: normalizedPrNumber,
      commitLast,
    }, {
      category: 'pr_commits',
      repo,
      prNumber: normalizedPrNumber,
      recordApiCallImpl,
    });
    const pr = extractGraphqlPr(payload);
    const nodes = pr?.commits?.nodes || [];
    const subjects = Array.isArray(nodes) ? nodes.map(normalizeCommitSubject).filter(Boolean) : [];
    return includeRevisions
      ? { subjects, headSha: pr?.headRefOid ?? null, baseSha: pr?.baseRefOid ?? null }
      : subjects;
  } catch (err) {
    throw err;
  }
}

async function fetchPullRequestMergeability(repo, prNumber, {
  execFileImpl = execFileAsync,
  recordApiCallImpl = recordApiCall,
  env = process.env,
} = {}) {
  const normalizedPrNumber = normalizePrNumber(prNumber);
  const startedAt = Date.now();
  try {
    const { stdout } = await execReviewGh(execFileImpl, [
      'pr', 'view', String(normalizedPrNumber), '--repo', repo, '--json', 'mergeable,mergeStateStatus',
    ], env);
    const parsed = JSON.parse(String(stdout || '{}'));
    recordApiCallImpl?.({
      category: 'pr_mergeability',
      repo,
      prNumber: normalizedPrNumber,
      status: 200,
      durationMs: Date.now() - startedAt,
    });
    return {
      mergeable: parsed?.mergeable ?? null,
      mergeStateStatus: parsed?.mergeStateStatus ?? null,
    };
  } catch (err) {
    recordApiCallImpl?.({
      category: 'pr_mergeability',
      repo,
      prNumber: normalizedPrNumber,
      status: apiStatusFromError(err),
      durationMs: Date.now() - startedAt,
    });
    throw err;
  }
}

const __test__ = {
  buildGhEnv,
  extractChecksConnection,
  execGhJson,
  extractGraphqlPr,
  fetchGraphqlConnectionPages,
  fetchGraphqlReviewContext,
  fetchGraphqlRollupMultiplexed,
  fetchGraphqlRollupPerList,
  fetchLegacyChecks,
  fetchLegacyComments,
  fetchLegacyHeadAndState,
  fetchLegacyPr,
  fetchLegacyReviewContextWithTelemetry,
  fetchLegacyReviews,
  dismissStandingChangesRequestedReviewsForHead,
  partitionStandingReviewsBySupersededHead,
  fetchPullRequestMergeability,
  fetchReviewBodiesForHead,
  standingChangesRequestedReviews,
  normalizeAdapterReviewContext,
  normalizeCheck,
  normalizeComment,
  normalizeCommitSubject,
  normalizePrNumber,
  normalizeReview,
  normalizeRollup,
  runGraphql,
  splitRepo,
  isGraphqlComplexityError,
  isGraphqlRollupDisabled,
  runGraphqlWithTelemetry,
};

export {
  fetchHammerReview,
  __test__,
  fetchPullRequestCommitSubjects,
  fetchPullRequestHeadAndState,
  fetchPullRequestMergeability,
  fetchPullRequestReviewContext,
  fetchPullRequestRollup,
  dismissStandingChangesRequestedReviewsForHead,
  fetchReviewBodiesForHead,
  fetchSubmittedReviewsForHead,
};
