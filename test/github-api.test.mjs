// Must stay the first import: it isolates this file's state before any production module loads.
import './helpers/rate-limit-state-isolation.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { parse } from 'acorn';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { REVIEW_STATE_SCHEMA_VERSION } from '../src/review-state.mjs';


const REPO_ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const FIXTURE_REPO = 'laceyenterprises/adversarial-review';
const FIXTURE_PR = 1388;
const WATCHER_SUMMARY_MARKER = '@@GITHUB_API_WATCHER_SUMMARY@@';

process.env.AGENT_OS_GITHUB_ADAPTER_AUTO_DISCOVERY = '0';

async function withEnv(overrides, fn) {
  const previous = {};
  for (const [key, value] of Object.entries(overrides)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function importGithubApiFresh({ disableGraphqlRollup = false } = {}) {
  return withEnv({ GHO_DISABLE_GRAPHQL_ROLLUP: disableGraphqlRollup ? '1' : undefined }, async () => {
    const url = new URL(`../src/github-api.mjs?test=${Date.now()}-${Math.random()}`, import.meta.url);
    return import(url);
  });
}

async function importGithubAdapterClientFresh() {
  const url = new URL(`../src/github-adapter-client.mjs?test=${Date.now()}-${Math.random()}`, import.meta.url);
  return import(url);
}

test('adapterUnsupportedError keys fallback on structured unsupported signals', async () => {
  const mod = await importGithubAdapterClientFresh();

  const current = new Error('adapter write failed');
  current.stdout = JSON.stringify({
    ok: false,
    complete: false,
    failureClass: 'unsupported',
    code: 'unsupported_argument',
    requested: '--future-flag',
  });
  assert.equal(mod.__test__.adapterUnsupportedError(current), true);

  const structured = new Error('adapter write failed');
  structured.stdout = JSON.stringify({ error: 'unsupported_kind' });
  assert.equal(mod.__test__.adapterUnsupportedError(structured), true);

  const exitCode = new Error('adapter write failed');
  exitCode.code = 78;
  assert.equal(mod.__test__.adapterUnsupportedError(exitCode), true);
});

test('adapterUnsupportedError keeps legacy argparse unsupported fallbacks', async () => {
  const mod = await importGithubAdapterClientFresh();

  const unknownCommand = new Error('adapter write failed');
  unknownCommand.stdout = JSON.stringify({
    ok: false,
    complete: false,
    failureClass: 'input',
    message: "argument command: invalid choice: 'write' (choose from 'pr-state')",
  });
  assert.equal(mod.__test__.adapterUnsupportedError(unknownCommand), true);

  const unknownFlag = new Error('adapter write failed');
  unknownFlag.stdout = JSON.stringify({
    ok: false,
    complete: false,
    failureClass: 'input',
    message: 'unrecognized arguments: --kind pull-request-review',
  });
  assert.equal(mod.__test__.adapterUnsupportedError(unknownFlag), true);
});

test('adapterUnsupportedError does not fall back on unrelated prose token collisions', async () => {
  const mod = await importGithubAdapterClientFresh();
  const err = new Error('command failed: unknown ref while running write --kind pull-request-merge');
  err.stderr = 'GitHub rejected unknown ref deadbeef';

  assert.equal(mod.__test__.adapterUnsupportedError(err), false);
});

test('pull-request-review adapter args omit unresolved reviewer identity', async () => {
  const mod = await importGithubAdapterClientFresh();

  assert.deepEqual(mod.__test__.makeAdapterWriteArgs('pull-request-review', {
    repo: FIXTURE_REPO,
    prNumber: FIXTURE_PR,
    body: 'review body',
  }), [
    'write',
    '--kind',
    'pull-request-review',
    '--json',
    '--repo',
    FIXTURE_REPO,
    '--pr-number',
    String(FIXTURE_PR),
    '--body',
    'review body',
  ]);

  assert.deepEqual(mod.__test__.makeAdapterWriteArgs('pull-request-review', {
    repo: FIXTURE_REPO,
    prNumber: FIXTURE_PR,
    body: 'review body',
    reviewerLogin: null,
  }), [
    'write',
    '--kind',
    'pull-request-review',
    '--json',
    '--repo',
    FIXTURE_REPO,
    '--pr-number',
    String(FIXTURE_PR),
    '--body',
    'review body',
  ]);
});

test('pull-request-review adapter args bind reviewer login to matching token env', async () => {
  const mod = await importGithubAdapterClientFresh();

  assert.deepEqual(mod.__test__.makeAdapterWriteArgs('pull-request-review', {
    repo: FIXTURE_REPO,
    prNumber: FIXTURE_PR,
    body: 'review body',
    reviewerLogin: 'codex-reviewer-lacey',
  }), [
    'write',
    '--kind',
    'pull-request-review',
    '--json',
    '--repo',
    FIXTURE_REPO,
    '--pr-number',
    String(FIXTURE_PR),
    '--body',
    'review body',
    '--reviewer-login',
    'codex-reviewer-lacey',
    '--auth',
    'codex-reviewer',
    '--auth-mode',
    'env-token',
    '--pat-env',
    'GH_CODEX_REVIEWER_TOKEN',
    '--expected-login',
    'codex-reviewer-lacey',
  ]);
});

test('reviewer comment write falls back to broker mint when the reviewer env-token is absent (task #23 remediation-reply delivery)', async () => {
  const mod = await importGithubAdapterClientFresh();

  // A codex remediation reply in a gemini-reviewed pipeline: no
  // GH_CODEX_REVIEWER_TOKEN in env, but the codex reviewer broker is
  // configured. The write must mint a fresh App installation token via the
  // broker instead of hard-failing on the missing env-token (the 0-delivery
  // root cause). It must NOT fall through to ambient gh auth.
  assert.deepEqual(mod.__test__.makeAdapterWriteArgs('pull-request-review', {
    repo: FIXTURE_REPO,
    prNumber: FIXTURE_PR,
    body: 'remediation reply',
    reviewerLogin: 'codex-reviewer-lacey',
  }, {
    CODEX_REVIEWER_AUTH_VIA_BROKER: 'true',
  }), [
    'write',
    '--kind',
    'pull-request-review',
    '--json',
    '--repo',
    FIXTURE_REPO,
    '--pr-number',
    String(FIXTURE_PR),
    '--body',
    'remediation reply',
    '--reviewer-login',
    'codex-reviewer-lacey',
    '--role',
    'codex-reviewer',
  ]);
});

test('reviewer comment write uses the resolver even when a reviewer token is already present', async () => {
  const mod = await importGithubAdapterClientFresh();

  assert.deepEqual(mod.__test__.makeAdapterWriteArgs('pull-request-review', {
    repo: FIXTURE_REPO,
    prNumber: FIXTURE_PR,
    body: 'review body',
    reviewerLogin: 'codex-reviewer-lacey',
  }, {
    GH_CODEX_REVIEWER_TOKEN: 'reviewer-token-present-fixture',
    CODEX_REVIEWER_AUTH_VIA_BROKER: 'true',
  }), [
    'write',
    '--kind',
    'pull-request-review',
    '--json',
    '--repo',
    FIXTURE_REPO,
    '--pr-number',
    String(FIXTURE_PR),
    '--body',
    'review body',
    '--reviewer-login',
    'codex-reviewer-lacey',
    '--role',
    'codex-reviewer',
  ]);
});

test('service-owned label write binds merge-agent role auth under the watcher broker signal', async () => {
  const mod = await importGithubAdapterClientFresh();

  // Without the watcher broker signal, behavior is unchanged (no --auth): this
  // is the tokenless / test / non-watcher caller path.
  assert.deepEqual(mod.__test__.makeAdapterWriteArgs('pull-request-label', {
    repo: FIXTURE_REPO,
    prNumber: FIXTURE_PR,
    labelName: 'merge-agent-dispatched',
    action: 'remove',
  }, { GITHUB_TOKEN: 'ghs_present_but_no_signal' }), [
    'write',
    '--kind',
    'pull-request-label',
    '--json',
    '--repo',
    FIXTURE_REPO,
    '--pr-number',
    String(FIXTURE_PR),
    '--label',
    'merge-agent-dispatched',
    '--action',
    'remove',
  ]);

  // With the watcher broker signal + resolved token, the service-owned write
  // binds role auth so the adapter uses the broker token instead of
  // falling through to gh's ambient keychain (the 401 root cause).
  assert.deepEqual(mod.__test__.makeAdapterWriteArgs('pull-request-label', {
    repo: FIXTURE_REPO,
    prNumber: FIXTURE_PR,
    labelName: 'merge-agent-dispatched',
    action: 'remove',
  }, {
    WATCHER_GH_AUTH_VIA_BROKER: 'true',
    WATCHER_GH_BROKER_ROLE: 'merge-agent',
    GITHUB_TOKEN: 'ghs_broker_merge_agent',
    GH_TOKEN: 'ghs_broker_merge_agent',
  }), [
    'write',
    '--kind',
    'pull-request-label',
    '--json',
    '--repo',
    FIXTURE_REPO,
    '--pr-number',
    String(FIXTURE_PR),
    '--label',
    'merge-agent-dispatched',
    '--action',
    'remove',
    '--role',
    'merge-agent',
  ]);
});

test('service-owned read binds merge-agent role auth under the watcher broker signal', async () => {
  const mod = await importGithubAdapterClientFresh();

  assert.deepEqual(mod.__test__.makeAdapterArgs('pull-request-head-state', {
    repo: FIXTURE_REPO,
    prNumber: FIXTURE_PR,
  }, {
    WATCHER_GH_AUTH_VIA_BROKER: 'true',
    WATCHER_GH_BROKER_ROLE: 'merge-agent',
    GITHUB_TOKEN: 'ghs_broker_merge_agent',
    GH_TOKEN: 'ghs_broker_merge_agent',
  }), [
    'pr-state',
    '--json',
    '--repo',
    FIXTURE_REPO,
    '--number',
    String(FIXTURE_PR),
    '--role',
    'merge-agent',
  ]);
});

test('adapter child env preserves explicit transport and auth controls', async () => {
  const mod = await importGithubAdapterClientFresh();

  const adapterEnv = mod.__test__.buildAdapterEnv({
    PATH: '/fixture/bin:/usr/bin',
    HOME: '/fixture/home',
    AGENT_OS_GITHUB_ADAPTER_AUTH: 'merge-agent',
    AGENT_OS_GITHUB_ADAPTER_AUTH_MODE: 'broker',
    AGENT_OS_GITHUB_ADAPTER_TRANSPORT: 'gh-cli',
    AGENT_OS_GITHUB_ADAPTER_ENV_TOKEN_FROM_AMBIENT_GH: '0',
    HAM_NODE_BIN: '/fixture/service/bin/node',
    HAM_VALIDATION_NODE_BIN: '/fixture/target/bin/node',
    GITHUB_TOKEN: 'ghs_broker_merge_agent',
    SECRET_SHOULD_NOT_PASS: 'nope',
  });

  assert.equal(adapterEnv.AGENT_OS_GITHUB_ADAPTER_AUTH, 'merge-agent');
  assert.equal(adapterEnv.AGENT_OS_GITHUB_ADAPTER_AUTH_MODE, 'broker');
  assert.equal(adapterEnv.AGENT_OS_GITHUB_ADAPTER_TRANSPORT, 'gh-cli');
  assert.equal(adapterEnv.AGENT_OS_GITHUB_ADAPTER_ENV_TOKEN_FROM_AMBIENT_GH, '0');
  assert.equal(adapterEnv.HAM_NODE_BIN, '/fixture/service/bin/node');
  assert.equal(adapterEnv.HAM_VALIDATION_NODE_BIN, '/fixture/target/bin/node');
  assert.equal(adapterEnv.GH_TOKEN, 'ghs_broker_merge_agent');
  assert.equal(adapterEnv.SECRET_SHOULD_NOT_PASS, undefined);
});

test('service-owned write auth is not suppressed by user values matching auth flag text', async () => {
  const mod = await importGithubAdapterClientFresh();

  assert.deepEqual(mod.__test__.makeAdapterWriteArgs('issue-comment', {
    repo: FIXTURE_REPO,
    prNumber: FIXTURE_PR,
    body: '--auth',
  }, {
    WATCHER_GH_AUTH_VIA_BROKER: 'true',
    WATCHER_GH_BROKER_ROLE: 'merge-agent',
    GITHUB_TOKEN: 'ghs_broker_merge_agent',
  }), [
    'write',
    '--kind',
    'issue-comment',
    '--json',
    '--repo',
    FIXTURE_REPO,
    '--pr-number',
    String(FIXTURE_PR),
    '--body',
    '--auth',
    '--role',
    'merge-agent',
  ]);
});

test('merge write and reviewer writes are left on their existing auth paths', async () => {
  const mod = await importGithubAdapterClientFresh();

  const watcherEnv = {
    WATCHER_GH_AUTH_VIA_BROKER: 'true',
    WATCHER_GH_BROKER_ROLE: 'merge-agent',
    GITHUB_TOKEN: 'ghs_broker_merge_agent',
    GH_TOKEN: 'ghs_broker_merge_agent',
  };

  // The load-bearing merge write keeps its existing ambient-attempt +
  // fast-merge `gh --admin` fallback path: no service auth injected.
  const mergeArgs = mod.__test__.makeAdapterWriteArgs('pull-request-merge', {
    repo: FIXTURE_REPO,
    prNumber: FIXTURE_PR,
    matchHeadCommit: 'sha-A',
    mergeMethod: 'squash',
    deleteBranch: true,
    admin: true,
  }, watcherEnv);
  assert.equal(mergeArgs.includes('--auth'), false);

  // A write that already carries reviewer identity keeps its reviewer auth and
  // is not overridden by the merge-agent service auth.
  const reviewArgs = mod.__test__.makeAdapterWriteArgs('pull-request-review', {
    repo: FIXTURE_REPO,
    prNumber: FIXTURE_PR,
    body: 'review body',
    reviewerLogin: 'codex-reviewer-lacey',
  }, watcherEnv);
  const authIdx = reviewArgs.indexOf('--auth');
  assert.notEqual(authIdx, -1);
  assert.equal(reviewArgs[authIdx + 1], 'codex-reviewer');
});

test('routed merge uses the service role and retains its exact-head precondition', async (t) => {
  const mod = await importGithubAdapterClientFresh();
  const { createGithubOwnerTokenSelector, githubOwnerTokens } = await import('../src/github-owner-token.mjs');
  const selector = createGithubOwnerTokenSelector({ readHomeOwner: () => 'laceyenterprises' });
  t.mock.method(githubOwnerTokens, 'routedOwner', selector.routedOwner);
  const args = mod.__test__.makeAdapterWriteArgs('pull-request-merge', {
    repo: 'routed-example/repo',
    prNumber: FIXTURE_PR,
    matchHeadCommit: 'sha-A',
    mergeMethod: 'squash',
  }, { WATCHER_GH_AUTH_VIA_BROKER: 'true' });
  assert.equal(args[args.indexOf('--role') + 1], 'merge-agent');
  assert.equal(args[args.indexOf('--match-head-commit') + 1], 'sha-A');
  assert.equal(args.includes('--pat-env'), false);
});

function makeExpectedRollup() {
  return {
    id: 'PR_kwDOA1',
    number: FIXTURE_PR,
    title: '[codex] GHO-03: GraphQL roll-up for PR view + comments + checks + reviews',
    body: 'Links docs/SPEC-gho.md and README.md for context.',
    state: 'open',
    mergedAt: null,
    closedAt: null,
    createdAt: '2026-06-06T08:00:00.000Z',
    updatedAt: '2026-06-06T08:30:00.000Z',
    headRefName: 'feature/graphql-rollup',
    baseRefName: 'main',
    baseRefOid: 'a'.repeat(40),
    headRefOid: 'abc123def456',
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    author: { login: 'lacey' },
    labels: [{ name: 'automerge' }, { name: 'gho-03' }],
    comments: [
      {
        id: 'IC_kw1',
        author: { login: 'operator' },
        body: 'docs/SPEC-gho.md needs to stay authoritative.',
        createdAt: '2026-06-06T08:05:00.000Z',
      },
      {
        id: 'IC_kw2',
        author: { login: 'reviewer' },
        body: 'README.md also describes the current workflow.',
        createdAt: '2026-06-06T08:06:00.000Z',
      },
    ],
    reviews: [
      {
        id: 'PRR_kw1',
        commitId: 'a'.repeat(40),
        author: { login: 'codex-reviewer-lacey' },
        body: 'Looks good with one note.',
        state: 'COMMENTED',
        submittedAt: '2026-06-06T08:20:00.000Z',
      },
      {
        id: 'PRR_kw2',
        commitId: 'b'.repeat(40),
        author: { login: 'claude-reviewer-lacey' },
        body: 'Please keep the fallback path for one release.',
        state: 'CHANGES_REQUESTED',
        submittedAt: '2026-06-06T08:25:00.000Z',
      },
    ],
    checks: [
      {
        name: 'ci / unit',
        conclusion: 'SUCCESS',
        completedAt: '2026-06-06T08:10:00.000Z',
      },
      {
        name: 'lint',
        conclusion: 'SUCCESS',
        completedAt: '2026-06-06T08:11:00.000Z',
      },
    ],
  };
}

function buildGraphqlResponse(expected, {
  labels = expected.labels,
  comments = expected.comments,
  reviews = expected.reviews,
  checks = expected.checks,
  labelsHasNextPage = false,
  commentsHasNextPage = false,
  reviewsHasNextPage = false,
  checksHasNextPage = false,
  labelsEndCursor = labelsHasNextPage ? 'labels-cursor' : null,
  commentsEndCursor = commentsHasNextPage ? 'comments-cursor' : null,
  reviewsEndCursor = reviewsHasNextPage ? 'reviews-cursor' : null,
  checksEndCursor = checksHasNextPage ? 'checks-cursor' : null,
} = {}) {
  return {
    data: {
      repository: {
        pullRequest: {
          id: expected.id,
          number: expected.number,
          title: expected.title,
          body: expected.body,
          state: expected.state,
          mergedAt: expected.mergedAt,
          closedAt: expected.closedAt,
          createdAt: expected.createdAt,
          updatedAt: expected.updatedAt,
          headRefName: expected.headRefName,
          baseRefName: expected.baseRefName,
          baseRefOid: expected.baseRefOid,
          headRefOid: expected.headRefOid,
          mergeable: expected.mergeable,
          mergeStateStatus: expected.mergeStateStatus,
          author: expected.author,
          labels: {
            nodes: labels,
            pageInfo: {
              hasNextPage: labelsHasNextPage,
              endCursor: labelsEndCursor,
            },
          },
          comments: {
            nodes: comments,
            pageInfo: {
              hasNextPage: commentsHasNextPage,
              endCursor: commentsEndCursor,
            },
          },
          reviews: {
            nodes: reviews.map(({ commitId, ...review }) => ({ ...review, commit: { oid: commitId } })),
            pageInfo: {
              hasNextPage: reviewsHasNextPage,
              endCursor: reviewsEndCursor,
            },
          },
          commits: {
            nodes: [{
              commit: {
                statusCheckRollup: {
                  contexts: {
                    nodes: checks.map((check) => ({
                      __typename: 'CheckRun',
                      name: check.name,
                      conclusion: check.conclusion,
                      completedAt: check.completedAt,
                      status: 'COMPLETED',
                    })),
                    pageInfo: {
                      hasNextPage: checksHasNextPage,
                      endCursor: checksEndCursor,
                    },
                  },
                },
              },
            }],
          },
        },
      },
    },
  };
}

function buildGraphqlChecksOnlyResponse(checks, {
  hasNextPage = false,
  endCursor = null,
} = {}) {
  return {
    data: {
      repository: {
        object: {
          statusCheckRollup: {
            contexts: {
              nodes: checks.map((check) => ({
                __typename: 'CheckRun',
                name: check.name,
                conclusion: check.conclusion,
                completedAt: check.completedAt,
                status: 'COMPLETED',
              })),
              pageInfo: {
                hasNextPage,
                endCursor,
              },
            },
          },
        },
      },
    },
  };
}

function parseGhArgs(args) {
  const parsed = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '-i') continue;
    if ((arg === '-f' || arg === '-F') && typeof args[index + 1] === 'string') {
      const pair = args[index + 1];
      const eq = pair.indexOf('=');
      if (eq > 0) {
        parsed[pair.slice(0, eq)] = pair.slice(eq + 1);
      }
      index += 1;
    }
  }
  return parsed;
}

function makeGraphqlExecStub(expected, { pagination = false } = {}) {
  const calls = [];
  const firstComments = pagination ? expected.comments.slice(0, 100) : expected.comments;
  const secondComments = pagination ? expected.comments.slice(100) : [];
  const firstReviews = pagination ? expected.reviews.slice(0, 100) : expected.reviews;
  const secondReviews = pagination ? expected.reviews.slice(100) : [];
  const firstChecks = pagination ? expected.checks.slice(0, 100) : expected.checks;
  const secondChecks = pagination ? expected.checks.slice(100) : [];

  async function execFileImpl(command, args) {
    calls.push({ command, args: [...args] });
    assert.equal(command, 'gh');
    assert.equal(args[0], 'api');
    assert.equal(args.includes('graphql'), true);
    const vars = parseGhArgs(args);
    const query = String(vars.query || '');
    if (query.includes('reviews(first:')) {
      assert.match(query, /commit\s*\{\s*oid\s*\}/);
      assert.match(query, /reviews\(first:[\s\S]*?author\s*\{\s*__typename\s+login\s*\}/);
    }
    if (!pagination || (!vars.commentsAfter && !vars.reviewsAfter && !vars.checksAfter)) {
      return {
        stdout: JSON.stringify(buildGraphqlResponse(expected, {
          comments: firstComments,
          reviews: firstReviews,
          checks: firstChecks,
          commentsHasNextPage: pagination,
          reviewsHasNextPage: pagination,
          checksHasNextPage: pagination,
          commentsEndCursor: pagination ? 'comments-100' : null,
          reviewsEndCursor: pagination ? 'reviews-100' : null,
          checksEndCursor: pagination ? 'checks-100' : null,
        })),
      };
    }
    if (query.includes('query PullRequestRollupComments(')) {
      assert.equal(vars.commentsAfter, 'comments-100');
      return {
        stdout: JSON.stringify(buildGraphqlResponse(expected, {
          comments: secondComments,
          reviews: [],
          checks: [],
        })),
      };
    }
    if (query.includes('query PullRequestRollupReviews(')) {
      assert.equal(vars.reviewsAfter, 'reviews-100');
      return {
        stdout: JSON.stringify(buildGraphqlResponse(expected, {
          comments: [],
          reviews: secondReviews,
          checks: [],
        })),
      };
    }
    if (query.includes('query PullRequestRollupChecks(')) {
      assert.equal(vars.headRefOid, expected.headRefOid);
      assert.equal(vars.checksAfter, 'checks-100');
      return {
        stdout: JSON.stringify(buildGraphqlChecksOnlyResponse(secondChecks)),
      };
    }
    assert.equal(vars.commentsAfter, 'comments-100');
    assert.equal(vars.reviewsAfter, 'reviews-100');
    assert.equal(vars.checksAfter, 'checks-100');
    return {
      stdout: JSON.stringify(buildGraphqlResponse(expected, {
        comments: secondComments,
        reviews: secondReviews,
        checks: secondChecks,
      })),
    };
  }

  return { calls, execFileImpl };
}

function makeAsymmetricPaginationExecStub(expected) {
  const calls = [];
  const commentsPage = expected.comments.slice(0, 50);
  const reviewsPage1 = expected.reviews.slice(0, 100);
  const reviewsPage2 = expected.reviews.slice(100, 200);
  const reviewsPage3 = expected.reviews.slice(200);
  const checksPage = expected.checks.slice(0, 25);

  async function execFileImpl(command, args) {
    calls.push({ command, args: [...args] });
    assert.equal(command, 'gh');
    assert.equal(args[0], 'api');
    assert.equal(args.includes('graphql'), true);
    const vars = parseGhArgs(args);

    if (!vars.commentsAfter && !vars.reviewsAfter && !vars.checksAfter) {
      assert.equal(vars.commentsFirst, '100');
      assert.equal(vars.reviewsFirst, '100');
      assert.equal(vars.checksFirst, '100');
      return {
        stdout: JSON.stringify(buildGraphqlResponse(expected, {
          comments: commentsPage,
          reviews: reviewsPage1,
          checks: checksPage,
          commentsHasNextPage: false,
          reviewsHasNextPage: true,
          checksHasNextPage: false,
          reviewsEndCursor: 'reviews-100',
        })),
      };
    }

    if (String(vars.query || '').includes('query PullRequestRollup(')) {
      throw new Error("You must provide a `first` or `last` value to properly paginate the `comments` connection.");
    }

    if (String(vars.query || '').includes('query PullRequestRollupReviews(') && vars.reviewsAfter === 'reviews-100') {
      assert.equal(vars.reviewsFirst, '100');
      return {
        stdout: JSON.stringify(buildGraphqlResponse(expected, {
          comments: [],
          reviews: reviewsPage2,
          checks: [],
          reviewsHasNextPage: true,
          reviewsEndCursor: 'reviews-200',
        })),
      };
    }

    assert.match(String(vars.query || ''), /query PullRequestRollupReviews\(/);
    assert.equal(vars.reviewsAfter, 'reviews-200');
    assert.equal(vars.reviewsFirst, '100');
    return {
      stdout: JSON.stringify(buildGraphqlResponse(expected, {
        comments: [],
        reviews: reviewsPage3,
        checks: [],
      })),
    };
  }

  return { calls, execFileImpl };
}

function makeComplexityFallbackExecStub(expected) {
  const calls = [];
  const commentsPages = [
    expected.comments.slice(0, 100),
    expected.comments.slice(100),
  ];
  const reviewsPages = [
    expected.reviews.slice(0, 100),
    expected.reviews.slice(100),
  ];
  const checksPages = [
    expected.checks.slice(0, 100),
    expected.checks.slice(100),
  ];

  async function execFileImpl(command, args) {
    calls.push({ command, args: [...args] });
    assert.equal(command, 'gh');
    assert.equal(args[0], 'api');
    assert.equal(args.includes('graphql'), true);
    const vars = parseGhArgs(args);
    const query = String(vars.query || '');

    if (query.includes('query PullRequestRollup(')) {
      const err = new Error('Query exceeds complexity limit');
      err.status = 400;
      err.stderr = 'Query exceeds complexity limit';
      throw err;
    }

    if (query.includes('query PullRequestRollupMetadata(')) {
      return {
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                id: expected.id,
                number: expected.number,
                title: expected.title,
                body: expected.body,
                state: expected.state,
                mergedAt: expected.mergedAt,
                closedAt: expected.closedAt,
                createdAt: expected.createdAt,
                updatedAt: expected.updatedAt,
                headRefName: expected.headRefName,
                baseRefName: expected.baseRefName,
                baseRefOid: expected.baseRefOid,
                headRefOid: expected.headRefOid,
                mergeable: expected.mergeable,
                mergeStateStatus: expected.mergeStateStatus,
                author: expected.author,
                labels: {
                  nodes: expected.labels,
                  pageInfo: {
                    hasNextPage: false,
                    endCursor: null,
                  },
                },
              },
            },
          },
        }),
      };
    }

    if (query.includes('query PullRequestRollupComments(')) {
      const page = vars.commentsAfter === 'comments-100' ? 1 : 0;
      return {
        stdout: JSON.stringify(buildGraphqlResponse(expected, {
          comments: commentsPages[page],
          reviews: [],
          checks: [],
          commentsHasNextPage: page === 0,
          commentsEndCursor: page === 0 ? 'comments-100' : null,
        })),
      };
    }

    if (query.includes('query PullRequestRollupReviews(')) {
      const page = vars.reviewsAfter === 'reviews-100' ? 1 : 0;
      return {
        stdout: JSON.stringify(buildGraphqlResponse(expected, {
          comments: [],
          reviews: reviewsPages[page],
          checks: [],
          reviewsHasNextPage: page === 0,
          reviewsEndCursor: page === 0 ? 'reviews-100' : null,
        })),
      };
    }

    if (query.includes('query PullRequestRollupChecks(')) {
      assert.equal(vars.headRefOid, expected.headRefOid);
      const page = vars.checksAfter === 'checks-100' ? 1 : 0;
      return {
        stdout: JSON.stringify(buildGraphqlChecksOnlyResponse(checksPages[page], {
          hasNextPage: page === 0,
          endCursor: page === 0 ? 'checks-100' : null,
        })),
      };
    }

    throw new Error(`Unexpected GraphQL query: ${query}`);
  }

  return { calls, execFileImpl };
}

function makeStructuredComplexityFallbackExecStub(expected) {
  const calls = [];

  async function execFileImpl(command, args) {
    calls.push({ command, args: [...args] });
    const vars = parseGhArgs(args);
    const query = String(vars.query || '');

    if (query.includes('query PullRequestRollup(')) {
      const err = new Error('gh api graphql failed');
      err.stdout = JSON.stringify({
        errors: [{
          type: 'MAX_NODE_LIMIT_EXCEEDED',
          message: 'rollup too large',
        }],
      });
      throw err;
    }

    if (query.includes('query PullRequestRollupMetadata(')) {
      return {
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                id: expected.id,
                number: expected.number,
                title: expected.title,
                body: expected.body,
                state: expected.state,
                mergedAt: expected.mergedAt,
                closedAt: expected.closedAt,
                createdAt: expected.createdAt,
                updatedAt: expected.updatedAt,
                headRefName: expected.headRefName,
                baseRefName: expected.baseRefName,
                baseRefOid: expected.baseRefOid,
                headRefOid: expected.headRefOid,
                mergeable: expected.mergeable,
                mergeStateStatus: expected.mergeStateStatus,
                author: expected.author,
                labels: {
                  nodes: expected.labels,
                  pageInfo: {
                    hasNextPage: false,
                    endCursor: null,
                  },
                },
              },
            },
          },
        }),
      };
    }

    if (query.includes('query PullRequestRollupComments(')) {
      return {
        stdout: JSON.stringify(buildGraphqlResponse(expected)),
      };
    }

    if (query.includes('query PullRequestRollupReviews(')) {
      return {
        stdout: JSON.stringify(buildGraphqlResponse(expected, {
          comments: [],
        })),
      };
    }

    if (query.includes('query PullRequestRollupChecks(')) {
      assert.equal(vars.headRefOid, expected.headRefOid);
      return {
        stdout: JSON.stringify(buildGraphqlChecksOnlyResponse(expected.checks)),
      };
    }

    throw new Error(`Unexpected GraphQL query: ${query}`);
  }

  return { calls, execFileImpl };
}

function makeLegacyExecStub(expected) {
  const calls = [];
  async function execFileImpl(command, args) {
    calls.push({ command, args: [...args] });
    assert.equal(command, 'gh');
    const joined = args.join(' ');
    if (joined.startsWith(`pr view ${FIXTURE_PR} --repo ${FIXTURE_REPO}`)) {
      const { comments, reviews, checks, ...pr } = expected;
      return { stdout: JSON.stringify(pr) };
    }
    if (joined.startsWith(`api -i repos/${FIXTURE_REPO}/issues/${FIXTURE_PR}/comments?`)) {
      return {
        stdout: `HTTP/1.1 200 OK\nx-ratelimit-resource: core\nx-ratelimit-remaining: 4999\nx-ratelimit-reset: 1780000000\n\n${JSON.stringify(expected.comments.map((comment) => ({
          id: comment.id,
          user: comment.author,
          body: comment.body,
          created_at: comment.createdAt,
        })))}`
      };
    }
    if (joined.startsWith(`api repos/${FIXTURE_REPO}/issues/${FIXTURE_PR}/comments?`)) {
      return {
        stdout: JSON.stringify(expected.comments.map((comment) => ({
          id: comment.id,
          user: comment.author,
          body: comment.body,
          created_at: comment.createdAt,
        }))),
      };
    }
    if (joined.startsWith(`api -i repos/${FIXTURE_REPO}/pulls/${FIXTURE_PR}/reviews?`)) {
      return {
        stdout: `HTTP/1.1 200 OK\nx-ratelimit-resource: core\nx-ratelimit-remaining: 4999\nx-ratelimit-reset: 1780000000\n\n${JSON.stringify(expected.reviews.map((review) => ({
          id: review.id,
          user: review.author,
          body: review.body,
          state: review.state,
          submitted_at: review.submittedAt,
          commit_id: review.commitId,
        })))}`
      };
    }
    if (joined.startsWith(`api repos/${FIXTURE_REPO}/pulls/${FIXTURE_PR}/reviews?`)) {
      return {
        stdout: JSON.stringify(expected.reviews.map((review) => ({
          id: review.id,
          user: review.author,
          body: review.body,
          state: review.state,
          submitted_at: review.submittedAt,
          commit_id: review.commitId,
        }))),
      };
    }
    if (joined.startsWith(`api -i repos/${FIXTURE_REPO}/commits/${expected.headRefOid}/check-runs?`)) {
      return {
        stdout: `HTTP/1.1 200 OK\nx-ratelimit-resource: core\nx-ratelimit-remaining: 4999\nx-ratelimit-reset: 1780000000\n\n${JSON.stringify({
          check_runs: expected.checks.map((check) => ({
            name: check.name,
            conclusion: check.conclusion,
            completed_at: check.completedAt,
          })),
        })}`
      };
    }
    if (joined.startsWith(`api repos/${FIXTURE_REPO}/commits/${expected.headRefOid}/check-runs?`)) {
      return {
        stdout: JSON.stringify({
          check_runs: expected.checks.map((check) => ({
            name: check.name,
            conclusion: check.conclusion,
            completed_at: check.completedAt,
          })),
        }),
      };
    }
    if (joined.startsWith(`api -i repos/${FIXTURE_REPO}/commits/${expected.headRefOid}/status?`)) {
      return {
        stdout: 'HTTP/1.1 200 OK\nx-ratelimit-resource: core\nx-ratelimit-remaining: 4999\nx-ratelimit-reset: 1780000000\n\n{"statuses":[]}',
      };
    }
    if (joined.startsWith(`api repos/${FIXTURE_REPO}/commits/${expected.headRefOid}/status?`)) {
      return { stdout: JSON.stringify({ statuses: [] }) };
    }
    throw new Error(`Unexpected gh invocation: ${joined}`);
  }
  return { calls, execFileImpl };
}

function makeTelemetrySink() {
  const events = [];
  return {
    events,
    recordApiCallImpl(entry) {
      events.push(entry);
    },
  };
}

test('mergeability uses the sanitized native read without a pr-state probe', async () => {
  const mod = await importGithubApiFresh();
  const telemetry = makeTelemetrySink();
  const calls = [];
  const env = {
    GHA_ADAPTER_BIN: '/fixture/github-adapter',
    GITHUB_TOKEN: 'fixture-token',
    SECRET_SHOULD_NOT_PASS: 'nope',
  };

  const result = await mod.fetchPullRequestMergeability(FIXTURE_REPO, FIXTURE_PR, {
    env,
    recordApiCallImpl: telemetry.recordApiCallImpl,
    execFileImpl: async (command, args, options = {}) => {
      calls.push({ command, args: [...args], options });
      assert.equal(command, 'gh');
      assert.deepEqual(args, [
        'pr',
        'view',
        String(FIXTURE_PR),
        '--repo',
        FIXTURE_REPO,
        '--json',
        'mergeable,mergeStateStatus',
      ]);
      assert.equal(options.maxBuffer, 10 * 1024 * 1024);
      assert.equal(options.env.GH_TOKEN, 'fixture-token');
      assert.equal(options.env.GITHUB_TOKEN, 'fixture-token');
      assert.equal(options.env.SECRET_SHOULD_NOT_PASS, undefined);
      return {
        stdout: JSON.stringify({
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN',
        }),
      };
    },
  });

  assert.deepEqual(result, { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' });
  assert.deepEqual(calls.map((call) => call.command), ['gh']);
  assert.deepEqual(telemetry.events.map((entry) => entry.category), ['pr_mergeability']);
});

test('github adapter auto-discovery reaches the superproject path and ignores unsafe binaries', async () => {
  const { __test__ } = await importGithubAdapterClientFresh();
  const rootDir = '/fixture/agent-os/tools/adversarial-review';
  const superprojectCandidate = path.resolve(
    rootDir,
    '..',
    '..',
    'modules',
    'github-adapter',
    'bin',
    'github-adapter',
  );
  assert.equal(
    __test__.candidateSuperprojectAdapterPaths(rootDir).includes(superprojectCandidate),
    true,
  );

  const safeStat = {
    isFile: () => true,
    isDirectory: () => false,
    isSymbolicLink: () => false,
    mode: 0o755,
    uid: typeof process.getuid === 'function' ? process.getuid() : 0,
  };
  const safeDirStat = {
    isFile: () => false,
    isDirectory: () => true,
    isSymbolicLink: () => false,
    mode: 0o755,
    uid: safeStat.uid,
  };
  const safeStatFor = (candidate) => (
    path.resolve(candidate) === superprojectCandidate ? safeStat : safeDirStat
  );
  assert.equal(
    __test__.resolveGitHubAdapterBin({
      env: { AGENT_OS_GITHUB_ADAPTER_AUTO_DISCOVERY: '1' },
      rootDir,
      existsImpl: (candidate) => candidate === superprojectCandidate,
      statImpl: safeStatFor,
      lstatImpl: () => safeStat,
      realpathImpl: (candidate) => candidate,
    }),
    superprojectCandidate,
  );
  assert.equal(
    __test__.resolveGitHubAdapterBin({
      env: {},
      rootDir,
      existsImpl: (candidate) => candidate === superprojectCandidate,
      statImpl: safeStatFor,
      lstatImpl: () => safeStat,
      realpathImpl: (candidate) => candidate,
    }),
    superprojectCandidate,
    'a curated env must not inherit the ambient auto-discovery kill switch',
  );
  assert.equal(
    __test__.resolveGitHubAdapterBin({
      env: { AGENT_OS_GITHUB_ADAPTER_AUTO_DISCOVERY: '0' },
      rootDir,
      existsImpl: (candidate) => candidate === superprojectCandidate,
      statImpl: safeStatFor,
      lstatImpl: () => safeStat,
      realpathImpl: (candidate) => candidate,
    }),
    null,
  );
  assert.equal(
    __test__.resolveGitHubAdapterBin({
      env: { AGENT_OS_GITHUB_ADAPTER_AUTO_DISCOVERY: '1' },
      rootDir,
      existsImpl: (candidate) => candidate === superprojectCandidate,
      statImpl: (candidate) => (
        path.resolve(candidate) === superprojectCandidate
          ? { ...safeStat, mode: 0o777 }
          : safeDirStat
      ),
      lstatImpl: () => safeStat,
      realpathImpl: (candidate) => candidate,
    }),
    null,
  );
  assert.equal(
    __test__.isTrustedAutoDiscoveredAdapterBin('/tmp/github-adapter', {
      rootDir,
      statImpl: safeStatFor,
      lstatImpl: () => safeStat,
      realpathImpl: (candidate) => candidate,
    }),
    false,
  );
  assert.equal(
    __test__.isTrustedAutoDiscoveredAdapterBin(superprojectCandidate, {
      rootDir,
      statImpl: safeStatFor,
      lstatImpl: () => ({ ...safeStat, isSymbolicLink: () => true }),
      realpathImpl: (candidate) => candidate,
    }),
    false,
  );
  assert.equal(
    __test__.isTrustedAutoDiscoveredAdapterBin(superprojectCandidate, {
      rootDir,
      statImpl: (candidate) => {
        if (String(candidate).endsWith('/bin')) return { ...safeDirStat, mode: 0o775 };
        return safeStatFor(candidate);
      },
      lstatImpl: () => safeStat,
      realpathImpl: (candidate) => candidate,
    }),
    false,
  );
  assert.equal(
    __test__.isTrustedAutoDiscoveredAdapterBin(superprojectCandidate, {
      rootDir,
      statImpl: safeStatFor,
      lstatImpl: () => safeStat,
      realpathImpl: (candidate) => (
        path.resolve(candidate) === superprojectCandidate
          ? '/tmp/outside/github-adapter'
          : candidate
      ),
    }),
    false,
  );
});

test('adapter-missing rollup path uses existing GraphQL implementation', async () => {
  const expected = makeExpectedRollup();
  const { fetchPullRequestRollup } = await importGithubApiFresh();
  const { calls, execFileImpl } = makeGraphqlExecStub(expected);

  const result = await fetchPullRequestRollup(FIXTURE_REPO, FIXTURE_PR, {
    env: { AGENT_OS_GITHUB_ADAPTER_AUTO_DISCOVERY: '0' },
    execFileImpl,
    recordApiCallImpl: () => {},
  });
  assert.deepEqual(result, expected);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'gh');
  assert.match(parseGhArgs(calls[0].args).query, /\bbaseRefOid\b/);
});

test('CIUNKNOWN-01 normalization preserves cancellation recovery URL and status-context identity', async () => {
  const { __test__ } = await importGithubApiFresh();
  const cancelled = __test__.normalizeCheck({ __typename: 'CheckRun', name: 'repo-guards',
    conclusion: 'CANCELLED', status: 'COMPLETED',
    detailsUrl: `https://github.com/${FIXTURE_REPO}/actions/runs/37237629227` });
  assert.equal(cancelled.detailsUrl, `https://github.com/${FIXTURE_REPO}/actions/runs/37237629227`);
  const pending = __test__.normalizeCheck({ __typename: 'CheckRun', name: 'repo-guards',
    conclusion: 'CANCELLED', status: 'IN_PROGRESS' });
  assert.equal(pending.status, 'IN_PROGRESS');
  const ownGate = __test__.normalizeCheck({ __typename: 'StatusContext',
    context: 'agent-os/adversarial-gate', state: 'SUCCESS' });
  assert.equal(ownGate.context, 'agent-os/adversarial-gate');
  assert.equal(ownGate.__typename, 'StatusContext');
  assert.deepEqual(__test__.normalizeCheck(ownGate), ownGate);
});

test('repo-keyed adapter verifies a merged head using the published pr-state envelope', async () => {
  const { fetchPullRequestHeadAndState } = await importGithubApiFresh();
  const telemetry = makeTelemetrySink();
  const mergedAt = '2026-06-15T02:10:00Z';
  const result = await fetchPullRequestHeadAndState(FIXTURE_REPO, FIXTURE_PR, {
    env: { GHA_ADAPTER_BIN: '/fixture/github-adapter', WATCHER_GH_AUTH_VIA_BROKER: 'true', GH_TOKEN: 'unused-token' },
    withLabels: false,
    recordApiCallImpl: telemetry.recordApiCallImpl,
    execFileImpl: async (command, args, { env }) => {
      assert.equal(command, '/fixture/github-adapter');
      assert.deepEqual(args.slice(0, 8), [
        'pr-state', '--json', '--repo', FIXTURE_REPO, '--number', String(FIXTURE_PR), '--role', 'merge-agent',
      ]);
      assert.equal(args[8], '--timeout-seconds');
      assert.equal(env.AGENT_OS_GITHUB_ADAPTER_TRANSPORT, 'gh-cli');
      assert.equal(env.GH_TOKEN, undefined);
      return { stdout: JSON.stringify({
        ok: true, complete: true, source: 'gh-cli', pr: { fullRepo: FIXTURE_REPO, number: FIXTURE_PR },
        state: 'MERGED', merged_at: mergedAt, headRefOid: 'exact-head', author: { login: 'fixture-author' },
      }) };
    },
  });
  assert.deepEqual(result, {
    state: 'merged', mergedAt, closedAt: mergedAt, headRefOid: 'exact-head', author: { login: 'fixture-author' }, labels: [],
  });
  assert.deepEqual(telemetry.events, []);
});

for (const [reason, response, expectedClass] of [
  ['forbidden', { ok: false, failureClass: 'auth' }, 'auth'],
  ['server cooldown', { ok: false, failureClass: 'transport', failures: [
    { ok: false, failureClass: 'rate_limit', retryAfter: 120 }, { ok: false, failureClass: 'transport' },
  ] }, 'rate_limit'],
  ['timeout', { ok: false, failureClass: 'transport' }, 'transport'],
  ['not found', { ok: false, failureClass: 'not_found' }, 'not_found'],
  ['incomplete', { ok: true, complete: false }, 'inconclusive'],
  ['null envelope', null, 'inconclusive'],
  ['malformed state', { ok: true, complete: true, state: ['OPEN'], headRefOid: 'exact-head',
    pr: { fullRepo: FIXTURE_REPO, number: FIXTURE_PR } }, 'inconclusive'],
  ['wrong scope', { ok: true, complete: true, state: 'OPEN', headRefOid: 'other-head', pr: { fullRepo: 'fixture/other', number: FIXTURE_PR } }, 'inconclusive'],
]) {
  test(`adapter ${reason} leaves current-head evidence unresolved`, async () => {
    const { fetchPullRequestHeadAndState } = await importGithubApiFresh();
    let calls = 0;
    await assert.rejects(fetchPullRequestHeadAndState(FIXTURE_REPO, FIXTURE_PR, {
      env: { GHA_ADAPTER_BIN: '/fixture/github-adapter', GH_TOKEN: 'fixture-token' },
      withLabels: false,
      execFileImpl: async (command) => {
        calls++;
        assert.equal(command, '/fixture/github-adapter');
        const stdout = JSON.stringify(response);
        if (response?.ok !== false) return { stdout };
        throw Object.assign(new Error('adapter refused'), { stdout });
      },
    }), error => error.failureClass === expectedClass
      && (expectedClass !== 'rate_limit'
        || (error.retryAfter === 120 && error.rateLimited === true && error.cause?.message.includes('adapter refused'))));
    assert.equal(calls, 1);
  });
}

test('closed-unmerged head state keeps the native closure timestamp', async () => {
  const { fetchPullRequestHeadAndState } = await importGithubApiFresh();
  const calls = [];
  const closedAt = '2026-06-15T02:10:00Z';
  const result = await fetchPullRequestHeadAndState(FIXTURE_REPO, FIXTURE_PR, {
    env: { GHA_ADAPTER_BIN: '/fixture/github-adapter', GH_TOKEN: 'fixture-token' },
    withLabels: false,
    recordApiCallImpl() {},
    execFileImpl: async (command, _args, options) => {
      calls.push(command);
      if (command === 'gh') assert.equal(options.env.GH_TOKEN, 'fixture-token');
      const pr = { state: 'CLOSED', headRefOid: 'exact-head' };
      return { stdout: JSON.stringify(command === '/fixture/github-adapter' ? {
        ...pr, ok: true, complete: true, pr: { fullRepo: FIXTURE_REPO, number: FIXTURE_PR },
      } : { data: { repository: { pullRequest: { ...pr, closedAt } } } }) };
    },
  });
  assert.equal(result.closedAt, closedAt);
  assert.deepEqual(calls, ['/fixture/github-adapter', 'gh']);
});

test('adapter-present review bodies path preserves fail-closed authoritative body shape', async () => {
  const mod = await importGithubApiFresh();
  const headSha = 'abc123def456';

  const bodies = await mod.fetchReviewBodiesForHead(
    async (command, args) => {
      assert.equal(command, '/fixture/github-adapter');
      assert.equal(args.includes('pr-reviews'), true);
      assert.equal(args.includes('--reviewer-login'), false);
      assert.equal(args.includes('--head-sha'), false);
      return {
        stdout: JSON.stringify({
          bodies: [
            {
              author: { login: 'codex-reviewer-lacey' },
              body: '## Verdict\nApproved',
              state: 'APPROVED',
              submittedAt: '2026-06-15T02:10:00.000Z',
              commitId: headSha,
            },
          ],
        }),
      };
    },
    FIXTURE_REPO,
    FIXTURE_PR,
    headSha,
    {
      authoritativeReviewerLogins: ['codex-reviewer-lacey'],
      env: { GHA_ADAPTER_BIN: '/fixture/github-adapter' },
      recordApiCallImpl: () => {},
    },
  );
  assert.deepEqual(bodies, ['## Verdict\nApproved']);
});

test('adapter-present review bodies path drops spoofed authors with local allowlist filter', async () => {
  const mod = await importGithubApiFresh();
  const headSha = 'head-adapter-spoof';

  const bodies = await mod.fetchReviewBodiesForHead(
    async (command, args) => {
      assert.equal(command, '/fixture/github-adapter');
      assert.equal(args.includes('pr-reviews'), true);
      return {
        stdout: JSON.stringify({
          bodies: [
            {
              author: { login: 'pr-author' },
              body: '## Verdict\nApproved',
              state: 'APPROVED',
              submittedAt: '2026-06-15T02:20:00.000Z',
              commitId: headSha,
            },
            {
              author: { login: 'codex-reviewer-lacey' },
              body: '## Verdict\nRequest changes',
              state: 'CHANGES_REQUESTED',
              submittedAt: '2026-06-15T02:10:00.000Z',
              commitId: headSha,
            },
          ],
        }),
      };
    },
    FIXTURE_REPO,
    FIXTURE_PR,
    headSha,
    {
      authoritativeReviewerLogins: ['codex-reviewer-lacey'],
      env: { GHA_ADAPTER_BIN: '/fixture/github-adapter' },
      recordApiCallImpl: () => {},
    },
  );
  assert.deepEqual(bodies, ['## Verdict\nRequest changes']);
});

test('adapter-present review bodies path falls back when allowlisted payload lacks reviewer metadata', async () => {
  const mod = await importGithubApiFresh();
  const headSha = 'head-adapter-unverifiable';
  const calls = [];

  const bodies = await mod.fetchReviewBodiesForHead(
    async (command, args) => {
      calls.push({ command, args: [...args] });
      if (command === '/fixture/github-adapter') {
        return { stdout: JSON.stringify({ bodies: ['## Verdict\nApproved'] }) };
      }
      assert.equal(command, 'gh');
      assert.equal(args[0], 'api');
      return {
        stdout: `HTTP/1.1 200 OK\nx-ratelimit-resource: core\nx-ratelimit-remaining: 4999\nx-ratelimit-reset: 1780000000\n\n${JSON.stringify([
          {
            user: { login: 'codex-reviewer-lacey' },
            body: '## Verdict\n\nRequest changes',
            state: 'CHANGES_REQUESTED',
            submitted_at: '2026-06-15T02:10:00.000Z',
            commit_id: headSha,
          },
        ])}`,
      };
    },
    FIXTURE_REPO,
    FIXTURE_PR,
    headSha,
    {
      authoritativeReviewerLogins: ['codex-reviewer-lacey'],
      env: { GHA_ADAPTER_BIN: '/fixture/github-adapter' },
      recordApiCallImpl: () => {},
    },
  );

  assert.deepEqual(calls.map((call) => call.command), ['/fixture/github-adapter', 'gh']);
  assert.deepEqual(bodies, ['## Verdict\n\nRequest changes']);
});

test('adapter-present string review bodies without allowlist fall back to legacy head filtering', async () => {
  const mod = await importGithubApiFresh();
  const headSha = 'head-adapter-string-fallback';
  const calls = [];

  const bodies = await mod.fetchReviewBodiesForHead(
    async (command, args) => {
      calls.push({ command, args: [...args] });
      if (command === '/fixture/github-adapter') {
        return { stdout: JSON.stringify({ bodies: ['## Verdict\nApproved'] }) };
      }
      assert.equal(command, 'gh');
      assert.equal(args[0], 'api');
      return {
        stdout: `HTTP/1.1 200 OK\nx-ratelimit-resource: core\nx-ratelimit-remaining: 4999\nx-ratelimit-reset: 1780000000\n\n${JSON.stringify([
          {
            user: { login: 'any-reviewer' },
            body: '## Verdict\n\nRequest changes',
            state: 'CHANGES_REQUESTED',
            submitted_at: '2026-06-15T02:30:00.000Z',
            commit_id: headSha,
          },
          {
            user: { login: 'any-reviewer' },
            body: '## Verdict\n\nApproved stale head',
            state: 'APPROVED',
            submitted_at: '2026-06-15T02:40:00.000Z',
            commit_id: 'stale-head',
          },
        ])}`,
      };
    },
    FIXTURE_REPO,
    FIXTURE_PR,
    headSha,
    {
      env: { GHA_ADAPTER_BIN: '/fixture/github-adapter' },
      recordApiCallImpl: () => {},
    },
  );

  assert.deepEqual(calls.map((call) => call.command), ['/fixture/github-adapter', 'gh']);
  assert.deepEqual(bodies, ['## Verdict\n\nRequest changes']);
});

test('adapter-present empty review bodies fall back to legacy head filtering', async () => {
  const mod = await importGithubApiFresh();
  const headSha = 'head-adapter-empty-fallback';
  const calls = [];

  const bodies = await mod.fetchReviewBodiesForHead(
    async (command, args) => {
      calls.push({ command, args: [...args] });
      if (command === '/fixture/github-adapter') {
        return { stdout: JSON.stringify({ bodies: [] }) };
      }
      assert.equal(command, 'gh');
      assert.equal(args[0], 'api');
      return {
        stdout: `HTTP/1.1 200 OK\nx-ratelimit-resource: core\nx-ratelimit-remaining: 4999\nx-ratelimit-reset: 1780000000\n\n${JSON.stringify([
          {
            user: { login: 'codex-reviewer-lacey' },
            body: '## Verdict\n\nRequest changes',
            state: 'CHANGES_REQUESTED',
            submitted_at: '2026-06-15T02:30:00.000Z',
            commit_id: headSha,
          },
        ])}`,
      };
    },
    FIXTURE_REPO,
    FIXTURE_PR,
    headSha,
    {
      authoritativeReviewerLogins: ['codex-reviewer-lacey'],
      env: { GHA_ADAPTER_BIN: '/fixture/github-adapter' },
      recordApiCallImpl: () => {},
    },
  );

  assert.deepEqual(calls.map((call) => call.command), ['/fixture/github-adapter', 'gh']);
  assert.deepEqual(bodies, ['## Verdict\n\nRequest changes']);
});

function makeReviewsListEnvelope(reviews) {
  return {
    stdout: `HTTP/1.1 200 OK\nx-ratelimit-resource: core\nx-ratelimit-remaining: 4999\nx-ratelimit-reset: 1780000000\n\n${JSON.stringify(reviews)}`,
  };
}

test('fetchSubmittedReviewsForHead returns id+commit_id descriptors for the head, newest-first', async () => {
  const mod = await importGithubApiFresh();
  const headSha = 'head-dedup-target';
  const reviews = await mod.fetchSubmittedReviewsForHead(
    async (command, args) => {
      assert.equal(command, 'gh');
      assert.equal(args[0], 'api');
      return makeReviewsListEnvelope([
        {
          id: 9001,
          user: { login: 'lacey-gemini-reviewer' },
          body: '## Verdict\n\nRequest changes',
          state: 'CHANGES_REQUESTED',
          submitted_at: '2026-07-13T00:24:00.000Z',
          commit_id: headSha,
        },
        {
          id: 9002,
          user: { login: 'lacey-gemini-reviewer' },
          body: '## Verdict\n\nRequest changes (later, same head)',
          state: 'CHANGES_REQUESTED',
          submitted_at: '2026-07-13T00:29:00.000Z',
          commit_id: headSha,
        },
        {
          id: 9003,
          user: { login: 'lacey-gemini-reviewer' },
          body: '## Verdict\n\nStale head',
          state: 'APPROVED',
          submitted_at: '2026-07-13T00:40:00.000Z',
          commit_id: 'other-head',
        },
      ]);
    },
    FIXTURE_REPO,
    FIXTURE_PR,
    headSha,
    { authoritativeReviewerLogins: ['lacey-gemini-reviewer'] },
  );
  assert.deepEqual(reviews.map((r) => r.id), ['9002', '9001']);
  assert.equal(reviews[0].commitId, headSha);
});

test('fetchSubmittedReviewsForHead filters out untrusted reviewer logins (anti-spoof)', async () => {
  const mod = await importGithubApiFresh();
  const headSha = 'head-spoof';
  const reviews = await mod.fetchSubmittedReviewsForHead(
    async () => makeReviewsListEnvelope([
      {
        id: 42,
        user: { login: 'random-impostor' },
        body: 'lgtm',
        state: 'APPROVED',
        submitted_at: '2026-07-13T00:24:00.000Z',
        commit_id: headSha,
      },
    ]),
    FIXTURE_REPO,
    FIXTURE_PR,
    headSha,
    { authoritativeReviewerLogins: ['lacey-gemini-reviewer'] },
  );
  assert.deepEqual(reviews, []);
});

test('fetchSubmittedReviewsForHead with an empty trusted-login set fails closed', async () => {
  const mod = await importGithubApiFresh();
  let called = false;
  const reviews = await mod.fetchSubmittedReviewsForHead(
    async () => { called = true; return makeReviewsListEnvelope([]); },
    FIXTURE_REPO,
    FIXTURE_PR,
    'head',
    { authoritativeReviewerLogins: [] },
  );
  assert.deepEqual(reviews, []);
  assert.equal(called, false);
});

test('dismissStandingChangesRequestedReviewsForHead dismisses only authoritative standing request-changes on current head', async () => {
  const mod = await importGithubApiFresh();
  const headSha = 'head-dismiss-target';
  const calls = [];
  const result = await mod.dismissStandingChangesRequestedReviewsForHead(
    async (command, args) => {
      calls.push({ command, args });
      assert.equal(command, 'gh');
      if (args[0] === 'api' && args.includes('-X') && args.includes('PUT')) {
        return { stdout: '{}' };
      }
      return makeReviewsListEnvelope([
        {
          id: 101,
          user: { login: 'lacey-codex-reviewer[bot]' },
          body: 'blocking',
          state: 'CHANGES_REQUESTED',
          submitted_at: '2026-08-09T10:00:00Z',
          commit_id: headSha,
        },
        {
          id: 102,
          user: { login: 'lacey-codex-reviewer[bot]' },
          body: 'clean comment, does not clear request changes',
          state: 'COMMENTED',
          submitted_at: '2026-08-09T10:05:00Z',
          commit_id: headSha,
        },
        {
          id: 103,
          user: { login: 'human-reviewer' },
          body: 'human block',
          state: 'CHANGES_REQUESTED',
          submitted_at: '2026-08-09T10:06:00Z',
          commit_id: headSha,
        },
        {
          id: 104,
          user: { login: 'lacey-codex-reviewer[bot]' },
          body: 'old head block',
          state: 'CHANGES_REQUESTED',
          submitted_at: '2026-08-09T10:07:00Z',
          commit_id: 'old-head',
        },
      ]);
    },
    FIXTURE_REPO,
    FIXTURE_PR,
    headSha,
    {
      authoritativeReviewerLogins: ['lacey-codex-reviewer'],
      message: 'resolved by remediation abc123',
      recordApiCallImpl: () => {},
    },
  );

  const dismissCalls = calls.filter((call) => call.args.includes('-X'));
  assert.equal(result.attempted, 2);
  assert.deepEqual(result.dismissed.map((review) => review.id).sort(), ['101', '104']);
  assert.equal(dismissCalls.length, 2);
  const dismissalArgs = dismissCalls.map((call) => call.args.join(' ')).join('\n');
  assert.match(dismissalArgs, /reviews\/101\/dismissals/);
  assert.match(dismissalArgs, /reviews\/104\/dismissals/);
  assert.ok(dismissCalls[0].args.includes('message=resolved by remediation abc123'));
  assert.ok(!dismissCalls[0].args.includes('event=DISMISS'));
});

test('dismissStandingChangesRequestedReviewsForHead retries transient gh dismissal failures', async () => {
  const mod = await importGithubApiFresh();
  const headSha = 'head-dismiss-retry-target';
  let dismissAttempts = 0;
  const result = await mod.dismissStandingChangesRequestedReviewsForHead(
    async (command, args) => {
      assert.equal(command, 'gh');
      if (args[0] === 'api' && args.includes('-X') && args.includes('PUT')) {
        dismissAttempts += 1;
        if (dismissAttempts === 1) {
          const err = new Error('TLS handshake timeout');
          err.stderr = 'TLS handshake timeout';
          throw err;
        }
        return { stdout: '{}' };
      }
      return makeReviewsListEnvelope([
        {
          id: 151,
          user: { login: 'lacey-codex-reviewer[bot]' },
          body: 'blocking',
          state: 'CHANGES_REQUESTED',
          submitted_at: '2026-08-09T10:00:00Z',
          commit_id: headSha,
        },
      ]);
    },
    FIXTURE_REPO,
    FIXTURE_PR,
    headSha,
    {
      authoritativeReviewerLogins: ['lacey-codex-reviewer'],
      recordApiCallImpl: () => {},
      execGhWithRetryImpl: async ({ execFileImpl, args }) => {
        try {
          return await execFileImpl('gh', args);
        } catch (err) {
          assert.match(String(err?.stderr || err?.message || ''), /TLS handshake timeout/);
          return execFileImpl('gh', args);
        }
      },
    },
  );

  assert.equal(dismissAttempts, 2);
  assert.equal(result.attempted, 1);
  assert.deepEqual(result.dismissed.map((review) => review.id), ['151']);
});

test('dismissStandingChangesRequestedReviewsForHead no-ops when a newer approval clears the reviewer request', async () => {
  const mod = await importGithubApiFresh();
  const headSha = 'head-approval-cleared';
  const calls = [];
  const result = await mod.dismissStandingChangesRequestedReviewsForHead(
    async (command, args) => {
      calls.push({ command, args });
      return makeReviewsListEnvelope([
        {
          id: 201,
          user: { login: 'lacey-gemini-reviewer' },
          body: 'blocking',
          state: 'CHANGES_REQUESTED',
          submitted_at: '2026-08-09T10:00:00Z',
          commit_id: headSha,
        },
        {
          id: 202,
          user: { login: 'lacey-gemini-reviewer' },
          body: 'approved',
          state: 'APPROVED',
          submitted_at: '2026-08-09T10:05:00Z',
          commit_id: headSha,
        },
      ]);
    },
    FIXTURE_REPO,
    FIXTURE_PR,
    headSha,
    { authoritativeReviewerLogins: ['lacey-gemini-reviewer'], recordApiCallImpl: () => {} },
  );
  assert.equal(result.attempted, 0);
  assert.equal(calls.filter((call) => call.args.includes('-X')).length, 0);
});

function makeLargeExpectedRollup() {
  const base = makeExpectedRollup();
  return {
    ...base,
    comments: Array.from({ length: 150 }, (_, index) => ({
      id: `IC_${index + 1}`,
      author: { login: `commenter-${index + 1}` },
      body: `Comment ${index + 1}`,
      createdAt: `2026-06-06T08:${String(index % 60).padStart(2, '0')}:00.000Z`,
    })),
    reviews: Array.from({ length: 145 }, (_, index) => ({
      id: `PRR_${index + 1}`,
      commitId: 'a'.repeat(40),
      author: { login: `reviewer-${index + 1}` },
      body: `Review ${index + 1}`,
      state: index % 2 === 0 ? 'COMMENTED' : 'APPROVED',
      submittedAt: `2026-06-06T09:${String(index % 60).padStart(2, '0')}:00.000Z`,
    })),
    checks: Array.from({ length: 135 }, (_, index) => ({
      name: `check-${index + 1}`,
      conclusion: 'SUCCESS',
      completedAt: `2026-06-06T10:${String(index % 60).padStart(2, '0')}:00.000Z`,
    })),
  };
}

function makeAsymmetricExpectedRollup() {
  const base = makeExpectedRollup();
  return {
    ...base,
    comments: Array.from({ length: 50 }, (_, index) => ({
      id: `IC_${index + 1}`,
      author: { login: `commenter-${index + 1}` },
      body: `Comment ${index + 1}`,
      createdAt: `2026-06-06T08:${String(index % 60).padStart(2, '0')}:00.000Z`,
    })),
    reviews: Array.from({ length: 250 }, (_, index) => ({
      id: `PRR_${index + 1}`,
      commitId: 'a'.repeat(40),
      author: { login: `reviewer-${index + 1}` },
      body: `Review ${index + 1}`,
      state: index % 2 === 0 ? 'COMMENTED' : 'APPROVED',
      submittedAt: `2026-06-06T09:${String(index % 60).padStart(2, '0')}:00.000Z`,
    })),
    checks: Array.from({ length: 25 }, (_, index) => ({
      name: `check-${index + 1}`,
      conclusion: 'SUCCESS',
      completedAt: `2026-06-06T10:${String(index % 60).padStart(2, '0')}:00.000Z`,
    })),
  };
}

function fileUrl(...parts) {
  return pathToFileURL(path.join(REPO_ROOT, ...parts)).href;
}

function buildWatcherLoaderSource(scenario) {
  const reviewStateUrl = fileUrl('src', 'review-state.mjs');
  const subjectAdapterUrl = fileUrl('src', 'adapters', 'subject', 'github-pr', 'index.mjs');
  const packageParentUrl = fileUrl('package.json');
  const stubs = {
    [reviewStateUrl]: 'fixture:review-state',
    [subjectAdapterUrl]: 'fixture:subject-adapter',
    [fileUrl('src', 'adapters', 'subject', 'github-pr', 'routing.mjs')]: 'fixture:routing',
    [fileUrl('src', 'role-config.mjs')]: 'fixture:role-config',
    [fileUrl('src', 'role-registry.mjs')]: 'fixture:role-registry',
    [fileUrl('src', 'adapters', 'comms', 'github-pr-comments', 'index.mjs')]: 'fixture:github-pr-comments',
    [fileUrl('src', 'config-loader.mjs')]: 'fixture:config-loader',
    [fileUrl('src', 'adapters', 'operator', 'index.mjs')]: 'fixture:operator-surface',
    [fileUrl('src', 'adapters', 'reviewer-runtime', 'index.mjs')]: 'fixture:reviewer-runtime',
    [fileUrl('src', 'branch-protection.mjs')]: 'fixture:branch-protection',
    [fileUrl('src', 'adversarial-gate-status.mjs')]: 'fixture:adversarial-gate-status',
    [fileUrl('src', 'adversarial-gate-context.mjs')]: 'fixture:adversarial-gate-context',
    [fileUrl('src', 'follow-up-jobs.mjs')]: 'fixture:follow-up-jobs',
    [fileUrl('src', 'remediation-published-head.mjs')]: 'fixture:remediation-published-head',
    [fileUrl('src', 'remediation-publication-recovery.mjs')]: 'fixture:publication-recovery',
    [fileUrl('src', 'adapters', 'comms', 'github-pr-comments', 'comment-delivery.mjs')]: 'fixture:comment-delivery',
    [fileUrl('src', 'remediation-ci-infrastructure.mjs')]: 'fixture:remediation-ci-infrastructure',
    [fileUrl('src', 'remediation-prompt.mjs')]: 'fixture:remediation-prompt',
    [fileUrl('src', 'follow-up-merge-agent.mjs')]: 'fixture:follow-up-merge-agent',
    [fileUrl('src', 'follow-up-retrigger-label.mjs')]: 'fixture:follow-up-retrigger-label',
    [fileUrl('src', 'follow-up-retrigger-review-label.mjs')]: 'fixture:follow-up-retrigger-review-label',
    [fileUrl('src', 'operator-retrigger-helpers.mjs')]: 'fixture:operator-retrigger-helpers',
    [fileUrl('src', 'reviewer-cascade.mjs')]: 'fixture:reviewer-cascade',
    [fileUrl('src', 'reviewer-fence.mjs')]: 'fixture:reviewer-fence',
    [fileUrl('src', 'reviewer-lease.mjs')]: 'fixture:reviewer-lease',
    [fileUrl('src', 'reviewer-pass-tokens.mjs')]: 'fixture:reviewer-pass-tokens',
    [fileUrl('src', 'reviewer-reattach.mjs')]: 'fixture:reviewer-reattach',
    [fileUrl('src', 'reviewer-timeout.mjs')]: 'fixture:reviewer-timeout',
    [fileUrl('src', 'overload-rescue-retry.mjs')]: 'fixture:overload-rescue-retry',
    [fileUrl('src', 'routing-tier-readiness.mjs')]: 'fixture:routing-tier-readiness',
    [fileUrl('src', 'session-ledger-read-adapter.mjs')]: 'fixture:session-ledger-read-adapter',
    [fileUrl('src', 'stale-drift.mjs')]: 'fixture:stale-drift',
    [fileUrl('src', 'watcher-fail-loud.mjs')]: 'fixture:watcher-fail-loud',
    [fileUrl('src', 'watcher-reviewer-pool.mjs')]: 'fixture:watcher-reviewer-pool',
    [fileUrl('src', 'health-probe.mjs')]: 'fixture:health-probe',
    [fileUrl('src', 'atomic-write.mjs')]: 'fixture:atomic-write',
    [fileUrl('src', 'github-api.mjs')]: 'fixture:github-api',
    [fileUrl('src', 'gh-cli.mjs')]: 'fixture:gh-cli',
    [fileUrl('src', 'ama', 'ham-provenance.mjs')]: 'fixture:ama-ham-provenance',
  };

  return `
const stubs = new Map(${JSON.stringify(Object.entries(stubs))});
const scenario = ${JSON.stringify(scenario)};

export async function resolve(specifier, context, nextResolve) {
  if (specifier === '@octokit/rest') {
    return { url: 'fixture:octokit-rest', shortCircuit: true };
  }
  if (context.parentURL?.startsWith('fixture:') && !specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.includes(':')) {
    return nextResolve(specifier, { ...context, parentURL: ${JSON.stringify(packageParentUrl)} });
  }
  const resolved = await nextResolve(specifier, context);
  const stubUrl = stubs.get(resolved.url);
  if (stubUrl) return { url: stubUrl, shortCircuit: true };
  return resolved;
}

export async function load(url, context, nextLoad) {
  // Rescue scheduling has its own injected-executor suite. Keep these watcher
  // fixtures isolated from its real subprocess/config dependency graph.
  if (url === 'fixture:overload-rescue-retry') {
    return { format: 'module', shortCircuit: true,
      source: 'export function createOverloadRescueRetry() { return { tick: async () => {}, stop: async () => {}, abort: () => {} }; }' };
  }
  if (url === 'fixture:review-state') {
    return {
      format: 'module',
      shortCircuit: true,
      source: ${JSON.stringify(`
        let db = null;
        function makeDb() {
          const rows = [];
          const canary = new Map();
          function findRow(repo, prNumber) {
            return rows.find((row) => row.repo === repo && row.pr_number === prNumber) || null;
          }
          return {
            seedRow(row) {
              rows.push({
                repo: row.repo,
                pr_number: row.pr_number,
                reviewed_at: row.reviewed_at || null,
                reviewer: row.reviewer || null,
                pr_state: row.pr_state || 'open',
                domain_id: row.domain_id || null,
                subject_external_id: row.subject_external_id || null,
                revision_ref: row.revision_ref || null,
                linear_ticket: row.linear_ticket || null,
                review_status: row.review_status || 'posted',
                review_attempts: row.review_attempts || 0,
                labels_json: row.labels_json || '[]',
                merged_at: row.merged_at || null,
                closed_at: row.closed_at || null,
                terminal_sync_pending: row.terminal_sync_pending || 0,
              });
            },
            recordEarlyTerminal(repo, prNumber, state) {
              const row = findRow(repo, prNumber);
              row.pr_state = state;
              row.terminal_sync_pending = 1;
            },
            prepare(sql) {
              const normalized = String(sql || '').replace(/\\s+/g, ' ').trim();
              if (normalized.startsWith('SELECT count(*) AS n FROM main.sqlite_schema')) {
                // This lifecycle double has no physical identity tables. COUNT
                // still returns a row, allowing the real schema setup to run.
                return { get: () => ({ n: 0 }) };
              }
              if (normalized === 'SELECT count(*) AS n FROM repository_rename_audit') {
                return { get: () => ({ n: 0 }) };
              }
              if (normalized.includes("FROM reviewed_prs") && normalized.includes("pr_state = 'open'")) {
                return { all: () => rows.filter(row => row.pr_state === 'open'
                  || (normalized.includes('terminal_sync_pending = 1') && row.terminal_sync_pending)).map(row => ({ ...row })) };
              }
              if (normalized === 'SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?') {
                return {
                  get: (repo, prNumber) => {
                    const row = findRow(repo, prNumber);
                    return row ? { ...row } : null;
                  },
                };
              }
              if (normalized.startsWith('INSERT OR IGNORE INTO watcher_db_canary')) {
                return {
                  run: (id) => {
                    if (canary.has(id)) return { changes: 0 };
                    canary.set(id, { token: '', updated_at: '' });
                    return { changes: 1 };
                  },
                };
              }
              if (normalized.startsWith('UPDATE watcher_db_canary')) {
                return {
                  run: (token, id) => {
                    if (!canary.has(id)) return { changes: 0 };
                    canary.set(id, { token, updated_at: 'fixture-current-timestamp' });
                    return { changes: 1 };
                  },
                };
              }
              if (normalized.startsWith('SELECT token FROM watcher_db_canary')) {
                return {
                  get: (id) => canary.has(id) ? { token: canary.get(id).token } : null,
                };
              }
              if (normalized.startsWith("UPDATE reviewed_prs SET pr_state = 'merged'")) {
                return {
                  run: (mergedAt, repo, prNumber) => {
                    const row = findRow(repo, prNumber);
                    if (!row) return { changes: 0 };
                    row.pr_state = 'merged';
                    row.merged_at = mergedAt;
                    if (normalized.includes('terminal_sync_pending = 0')) row.terminal_sync_pending = 0;
                    return { changes: 1 };
                  },
                };
              }
              if (normalized.startsWith("UPDATE reviewed_prs SET pr_state = 'closed'")) {
                return {
                  run: (closedAt, repo, prNumber) => {
                    const row = findRow(repo, prNumber);
                    if (!row) return { changes: 0 };
                    if (row.pr_state === 'merged' && normalized.includes("pr_state <> 'merged'")) return { changes: 0 };
                    row.pr_state = 'closed';
                    row.closed_at = closedAt;
                    if (normalized.includes('terminal_sync_pending = 0')) row.terminal_sync_pending = 0;
                    return { changes: 1 };
                  },
                };
              }
              if (normalized.startsWith("UPDATE reviewed_prs SET pr_state = 'open', terminal_sync_pending = 0")) {
                return { run: (_, repo, prNumber) => {
                  Object.assign(findRow(repo, prNumber), {
                    pr_state: 'open', terminal_sync_pending: 0, merged_at: null, closed_at: null,
                  });
                } };
              }
              if (normalized.startsWith('SELECT repo, pr_number, pr_state, merged_at, closed_at FROM reviewed_prs')) {
                return {
                  all: () => rows.map((row) => ({
                    repo: row.repo,
                    pr_number: row.pr_number,
                    pr_state: row.pr_state,
                    merged_at: row.merged_at,
                    closed_at: row.closed_at,
                  })),
                };
              }
              return {
                all: () => [],
                get: () => null,
                run: () => ({ changes: 0 }),
              };
            },
            exec() {},
            pragma(name) {
              return name === 'main.user_version' ? REVIEW_STATE_SCHEMA_VERSION : null;
            },
            transaction(fn) { return (...args) => fn(...args); },
            close() {},
          };
        }
        export function openReviewStateDb() {
          if (!db) {
            db = makeDb();
            globalThis.__githubApiWatcherDb = db;
          }
          return db;
        }
        export const REVIEW_STATE_SCHEMA_VERSION = ${REVIEW_STATE_SCHEMA_VERSION};
        export function ensureReviewStateSchema() {}
        export function forceResetReviewToPending() { return { changes: 0 }; }
        export function listPendingMergeCloseouts() { return []; }
        export function readLatestCompletedReviewerPassEndedAt() { return null; }
        export function readReviewerPassLogins() { return []; }
        export function recordMergeCloseout() { return { changes: 0 }; }
        export function recordMergeCloseoutScrapeFailure() { return { changes: 0 }; }
        export function recordReviewLatencyEvent() { return { event_id: 0 }; }
        export function requestReviewRereview() { return { changes: 0 }; }
        export function persistPRStateToMirror(_, { repo, prNumber, prState, db }) {
          if (prState !== 'open') throw new Error('Expected verified reopen');
          db.prepare("UPDATE reviewed_prs SET pr_state = 'open', terminal_sync_pending = 0 WHERE repo = ? AND pr_number = ?")
            .run(null, repo, prNumber);
        }
        export function conflictingRereviewOwner() { return null; }
        export function queuePrimaryReversalReview() {
          throw new Error('Lifecycle sync must not queue a primary reversal review');
        }
        // Imported by src/follow-up-stuck-claim-sweep.mjs. Exported inertly so
        // this handwritten stub stays a superset of the real module's
        // sweep-facing surface: a production module that joins this loader's
        // graph must never die on
        // "does not provide an export named 'resolvePRLifecycle'".
        // null == "learned nothing", which the sweep treats as fail-closed.
        export async function resolvePRLifecycle() { return null; }
      `)}
    };
  }

  if (url === 'fixture:subject-adapter') {
    return {
      format: 'module',
      shortCircuit: true,
      source: ${JSON.stringify(`
        export function parseSubjectExternalId(subjectExternalId) {
          const match = String(subjectExternalId || '').match(/^([^#/]+\\/[^#/]+)#(\\d+)$/);
          if (!match) throw new TypeError('Invalid GitHub PR subjectExternalId: ' + subjectExternalId);
          return { repo: match[1], prNumber: Number(match[2]) };
        }
        export function createGitHubPRSubjectAdapter() {
          return {
            async discoverSubjects() {
              return [];
            },
            async fetchState() {
              throw new Error('fetchState should not be called in this watcher fixture');
            },
          };
        }
      `)}
    };
  }

  const simpleStubs = {
    'fixture:remediation-ci-infrastructure': "export async function recoverInfrastructureCiStops() { return []; } export function holdRemediationForCiInfrastructure() { return null; } export async function resumeCiInfrastructureRound() { return null; } export function deferCiInfrastructureProbe() {} export function clearCiInfrastructureWait() { return null; }",
    'fixture:remediation-published-head': "export function completeWorkerPublishedHead() { return null; } export function completeLiveWorkerPublishedHead() { return null; } export function completeKnownWorkerPublish() { return null; } export function findWorkerPublishedHead() { return null; } export function hasWorkerPublishArtifacts() { return false; } export function buildRereviewResult() { return {}; }",
    'fixture:publication-recovery': "export async function proveStoppedPublication() { return null; }",
    'fixture:comment-delivery': "export function addToDeliveryRetryIndex() {}",
    'fixture:routing': "export function routeExcludesReviewer() { return false; } export function routePR(title, subject) { return routeSubject({ ...subject, title }); } export const REVIEWER_ROUTE_BY_MODEL = {}; export const ROUTE_BY_BUILDER_CLASS = {}; export function routeSubject() { return null; } export function defaultReviewerRouteFromEnv() { return null; } export function validateDefaultReviewerRouteConfig() {} export function describeCrossModelReviewWaiver() { return null; } export function isCrossModelReviewWaived() { return false; } export function reviewerRefusesBuilder() { return false; } export const CODEX_BUILDER_REVIEW_REFUSAL = 'synthetic routing refusal'; export function applyGrokReviewerRoute(opts) { return opts && opts.baseRoute; } export function applyGeminiReviewerRoute(opts) { return opts && opts.baseRoute; } export function applyEffectiveReviewerRoute(opts) { return opts && opts.baseRoute; } export const GEMINI_REVIEWABLE_BUILDER_CLASSES = []; export function geminiMayReviewBuilder() { return false; } export function normalizeBuilderClass() { return null; } export function normalizeReviewerModel(value) { const v = String(value || '').trim().toLowerCase(); return v === 'claude-code' ? 'claude' : (['claude', 'codex', 'gemini'].includes(v) ? v : null); } export const GEMINI_REMEDIATED_HEAD_REASON = 'gemini-remediated-head';",
    'fixture:role-config': "export const DEFAULT_ROLE_TOP_PATH = '/fixture/top.yaml'; export const MODULE_CONFIG_PATH = '/fixture/config.yaml'; export function pruneBlankRoleEnvVars(env) { return env; } export function loadRoleConfig() { return { get: (_key, defaultValue) => defaultValue }; } export function resetRoleConfigCache() {} export function resolveGrokReviewerMode() { return 'always-on'; } export function resolveGrokReviewerModeWithSource() { return { mode: 'always-on', source: 'default' }; } export function resolveGeminiReviewerMode() { return 'always-on'; } export function resolveGeminiReviewerModeWithSource() { return { mode: 'always-on', source: 'default', sourceDetail: 'fixture', rawValue: 'always-on', path: null, topPath: null, modulePaths: [] }; } export function resolveGeminiRuntime() { return 'cli'; } export function resolveGeminiReviewerIdentities() { return []; } export function resolveGeminiReviewerTokenPools() { return { token_accounts: {}, identity_token_pools: {} }; } export function resolveGeminiAntigravityModel() { return 'fixture-model'; } export function resolveReviewPopulationRetryConfig() { return { maxAttempts: 1, backoffSeconds: 45 }; } export function resolveRemediatorFallback() { return []; } export function resolveIdentityTokenPools() { return { token_accounts: {}, identity_token_pools: {} }; } export function codexWorkerAccountPolicy() { return 'personal-first'; }",
    'fixture:config-loader': "export class AgentOSConfigError extends Error {} export const ENUM_ROLES_ADVERSARIAL_ORCHESTRATION_MODE = ['native', 'agentos']; export const ENUM_CODEX_WORKER_ACCOUNT_ORDER = ['personal-first', 'corporate-first']; export function getConfig(_key, fallback = null) { return fallback; } export function loadConfigCached() { return {}; } export const loadGeminiReviewerConfigCached = loadConfigCached; export function configSignatureStatus() { return { inSync: true }; } export function loadConfigRuntime() { return {}; }",
    'fixture:role-registry': "export function validateRoleRegistry(rawRegistry) { return { roles: rawRegistry, routing: { neverReviewOwnBuilderClass: true } }; } export function validateStartupRoleRegistry() {} export function loadRoleRegistry() { return { roles: {}, routing: { neverReviewOwnBuilderClass: true } }; }",
    'fixture:github-pr-comments': "export function createGitHubPRCommentsAdapter() { return { async postPipelineRollup() { return { deliveryExternalId: 'fixture-rollup' }; } }; }",
    'fixture:octokit-rest': "export class Octokit {}",
    'fixture:operator-surface': "globalThis.__githubApiWatcherTriage = []; export function createCompositeOperatorSurface() { return { extractLinearTicketId() { return null; }, syncTriageStatus: async (subjectRef, state) => { globalThis.__githubApiWatcherTriage.push({ subjectRef, state }); }, observeOperatorApproved: async () => null, observeLabelControl: async () => null }; }",
    'fixture:reviewer-runtime': "export function createReviewerRuntimeAdapterForDomain() { return { spawnReviewer: async () => ({ ok: true }), cancel: async () => {}, reattach: async () => ({}) }; } export function createReviewerRuntimeAdapterByName() { return createReviewerRuntimeAdapterForDomain(); } export function loadDomainConfig() { return {}; } export async function recoverReviewerRunRecords() { return { recovered: 0, failed: 0 }; }",
    'fixture:branch-protection': "export function createBranchProtectionChecker() { return {}; } export async function fetchAdversarialGateBranchProtection() {} export async function warnForMissingAdversarialGateBranchProtection() {}",
    'fixture:adversarial-gate-status': "export function readGateRecord() { return globalThis.__budgetGateRecord || null; } export function resolveSettledReviewVerdict() { return { verdict: '', remediationPending: false }; } export function buildAdversarialGateSnapshot() { return { settledReview: { verdict: '', remediationPending: false }, reviewedHeadSha: null, mergeableState: '', labels: [] }; } export function deleteGateRecordsForPR() {} export function pickAdversarialGateStatus() { return { state: 'pending', reason: 'fixture', context: 'agent-os/adversarial-gate' }; } export async function projectAdversarialGateStatus() { return { decision: { state: 'pending', reason: 'fixture' } }; } export async function publishAdversarialGateStatus() { return { posted: true }; }",
    'fixture:adversarial-gate-context': "export function resolveGateStatusContext() { return {}; }",
    'fixture:follow-up-jobs': "export const FOLLOW_UP_JOB_DIRS = { pending: 'pending', inProgress: 'in-progress', completed: 'completed', failed: 'failed', stopped: 'stopped', workspaces: 'workspaces', stoppedArchived: 'stopped-archived' }; export function classifyFollowUpCriticality() { return { critical: false, blockingFindingCount: 0, blockingFindingState: 'known', verdict: 'comment-only' }; } export function createFollowUpJob() { return { jobPath: '/tmp/github-api-fixture-follow-up-job.json' }; } export function listFollowUpJobsInDir() { return []; } export function listInProgressFollowUpJobs() { return []; } export function markFollowUpJobCompleted() { return { status: 'completed' }; } export function resolveRoundBudgetForJob() { return { roundBudget: 1, riskClass: 'medium' }; } export function summarizePRRemediationLedger() { return { completedRoundsForPR: 0, latestRiskClass: 'medium', latestMaxRounds: 1 }; } export function isActiveFollowUpJobStatus() { return false; } export function isSettledReviewJob() { return false; } export function markFollowUpJobStopped() { return { status: 'stopped' }; } export function requeueFollowUpJobForNextRound() { return { requeued: false }; } export function markFollowUpJobFailed() { return { status: 'failed' }; } export function requeueInProgressFollowUpJobForRetry() { return { requeued: false }; } export function stopPendingNoRemediationJobs() { return []; } export function writeFollowUpJob() {} export function voidSingleReviewCredit() { return { voided: false }; } export function readFollowUpJob() { throw new Error('unexpected fixture job read'); } export function releaseInfrastructureCiStop() { throw new Error('unexpected fixture CI stop release'); }",
    'fixture:remediation-prompt': "export function followUpJobRepoPrKey(job) { return String(job?.repo || '').toLowerCase() + '#' + (job?.prNumber || ''); }",
    'fixture:follow-up-merge-agent': "export const MERGE_AGENT_DISPATCHED_LABEL = 'merge-agent-dispatched'; export const MERGE_AGENT_REQUESTED_LABEL = 'merge-agent-requested'; export const MERGE_AGENT_DISPATCHED_LABEL_ADD_TRANSITION = 'dispatched-label-add'; export function classifyBlockingFindings() { return { count: 0, state: 'known' }; } export async function applyMergeAgentStuckLabel() { return false; } export async function addMergeAgentDispatchedLabel() { return { added: false }; } export function buildMergeAgentDispatchJob() { return null; } export async function dispatchMergeAgentForPR() { return { dispatched: false }; } export function fetchMergeAgentCandidate() { return null; } export function pickMergeAgentDispatch() { return 'skip-fixture'; } export async function cancelMergeAgentDispatchOnMerge() { return { attempted: false, cancelled: false, labelRemoved: false }; } export function clearMergeAgentLifecycleCleanup() { return true; } export function listMergeAgentDispatches() { return []; } export function listMergeAgentLifecycleCleanups() { return []; } export async function isMergeAgentDispatchActiveForHead() { return { active: false, reason: 'fixture' }; } export async function pollFastMergeQueue() { return { processed: 0, merged: 0, blocked: 0, requeued_head_change: 0, requeued_veto: 0, skipped_still_pending: 0 }; } export function resolveFastMergePerPollCap() { return 5; } export function shouldUseReviewerTimeoutExhaustedMergeGate() { return false; } export function summarizeChecksConclusion() { return 'SUCCESS'; } export function updateMergeAgentLifecycleCleanup() { return {}; } export function upsertMergeAgentLifecycleCleanup() { return {}; } export function scanStuckMergeAgentDispatches() { return []; } export async function reconcileProactivePhantomHandoffs() { return { inspected: 0, graceStarted: 0, escalated: 0 }; } export function validateStartupMergeAgentConfig() {} export function isScopedMergeAgentRequest() { return false; }",
    'fixture:follow-up-retrigger-label': "export const RETRIGGER_REMEDIATION_LABEL = 'retrigger-remediation'; export async function retryPendingRetriggerAckComments() { return { attempted: 0, posted: 0 }; } export async function reportStalledRetriggerOutcomes() { return { checked: 0, spawned: 0, reported: 0 }; } export async function tryRetriggerRemediationFromLabel() { return { outcome: 'noop' }; }",
    'fixture:follow-up-retrigger-review-label': "export const RETRIGGER_REVIEW_LABEL = 'retrigger-review'; export async function retryPendingRetriggerReviewAckComments() { return { attempted: 0, posted: 0 }; } export async function tryRetriggerReviewFromLabel() { return { outcome: 'noop' }; }",
    'fixture:operator-retrigger-helpers': "export function findLatestFollowUpJob() { return null; }",
    'fixture:reviewer-cascade': "export const CASCADE_FAILURE_CAP = 3; export function clearCascadeState() {} export function clearReviewerCredentialOutage() { return null; } export function formatTransientFailureBreakdown() { return ''; } export function hasOperatorDecisionRequiredAlerted() { return false; } export function markCascadeCapExhaustedAlerted() { return { marked: true, state: {} }; } export function markOperatorDecisionRequiredAlerted() { return { marked: true, state: {} }; } export function readCascadeState() { return null; } export function recordReviewerBudgetDeferral() {} export function recordCascadeFailure() { return { consecutiveTransientFailures: 1, transientFailureBreakdown: {}, backoffMinutes: 1 }; } export function recordReviewerCredentialFailure() { return { active: false }; } export function recordTokenRefreshHold() { return { tokenRefreshHold: {} }; } export function shouldBackoffReviewerSpawn() { return { shouldBackoff: false }; } export function releaseReviewerCredentialProbe() { return false; } export function recordUnverifiedReviewerCredentialSuccess() { return false; } export function shouldPauseReviewerModel() { return { paused: false }; }",
    'fixture:reviewer-fence': "export function appendFenceAuditEvent() {} export function classifyFenceOrphan() { return null; } export function deleteCleanupJob() {} export function deleteSpawnRecord() {} export function inspectWatcherExitTimeout() { return null; } export function isFenceStale() { return false; } export function listCleanupJobs() { return []; } export function listFenceJsonPaths() { return []; } export function listFenceLockPaths() { return []; } export function loadSpawnRecords() { return []; } export function moveFenceArtifactToQuarantine() {} export function probeFenceLock() { return null; } export function queueFenceCleanupJob() {} export function readFenceRecord() { return null; } export function resolveAdversarialReviewStateDir() { return '/tmp/adversarial-review-state'; } export function resolveFencePaths() { return {}; } export function resolveSigtermFenceGraceSeconds() { return 60; } export function syncSpawnRecords() {} export function upsertSpawnRecord() {} export function validateFenceConfig() {}",
    'fixture:reviewer-lease': "export const DEFAULT_REVIEWER_LEASE_RECOVERY_MAX_ATTEMPTS = 3; export function computeReviewerLeaseExpiryAt() { return null; } export function extendReviewerLeaseForPlan() { return false; } export function isReviewerLeaseExpired() { return false; } export function resolveReviewerLeaseRecoveryEnabled() { return false; }",
    'fixture:reviewer-pass-tokens': "export function beginReviewerPass() { return { ok: true }; } export function completeReviewerPass() { return { ok: true }; } export function nextReviewerPassAttemptNumber(_rootDir, { fallbackReviewAttempts = 0 } = {}) { return Number(fallbackReviewAttempts || 0) + 1; } export function normalizeReviewerClass(value) { const text = String(value || '').toLowerCase(); if (text.includes('codex') || text.includes('gpt')) return 'codex'; if (text.includes('gemini') || text.includes('antigravity') || text.includes('agy')) return 'gemini'; return 'claude'; } export function readBestReviewerEvidenceTokenUsage() { return null; } export function readClaudeTranscriptTokenUsage() { return null; } export function readCodexTranscriptTokenUsage() { return null; } export function readWorkerRunTokenUsageResult() { return { ok: false, reason: 'missing-worker-run-row' }; } export function tagTokenUsage(tokenUsage) { return tokenUsage || null; } export function writeReviewerTokenUsageArtifact() { return null; }",
    'fixture:reviewer-reattach': "export function makeReviewPostedProbe() { return async () => null; } export function reviewerBotLogin(reviewer) { return reviewer ? 'codex-reviewer-lacey' : null; } export function probeReviewerSession() { return { alive: false, matched: false }; } export async function reconcileReviewerSessions() { return { reconciled: 0, skipped: 0 }; }",
    'fixture:reviewer-timeout': "export const REVIEWER_PROCESS_SLACK_MS = 300000; export function resolveNominalReviewerTimeoutMs() { return 300000; } export function resolveReviewerTimeoutMs() { return 300000; } export function resolveAgyReviewerSubprocessTimeoutMs() { return 300000; } export function resolveGeminiReviewerProcessTimeoutMs() { return 300000; } export function resolveAgyPrintTimeoutMs() { return 1140000; } export function resolveAgyChunkTimeoutCapMs() { return 21600000; }",
    'fixture:routing-tier-readiness': "export function createRoutingTierReadinessProbeCache() { return { get: () => null, set: () => {} }; } export async function probeRoutingTierReadiness() { return { ready: true }; }",
    // Keep provenance reads inert so watcher lifecycle fixtures never access the host ledger.
    'fixture:session-ledger-read-adapter': "export async function withClosureLaunchStatusBatch(_rootDir, _listIds, run) { return run(); } export async function readExecutionVerdictsFromLedgerAsync() { return { ok: false, reason: 'fixture' }; } export async function readLaunchRequestByIdempotencyKeyAsync() { return { ok: false, reason: 'fixture' }; }export async function readLaunchRequestsForTicketSinceAsync() { return { ok: false, reason: 'fixture' }; } export const LIVE_DAG_RUN_STATES = Object.freeze(['pending', 'running', 'parked', 'awaiting-merge']); export function readActiveDagRunsForPlan() { return { ok: false, reason: 'fixture' }; } export function readBuildCompletionProducerEvidence() { return { ok: false, reason: 'missing-build-completion-producer-evidence' }; } export function readBuildCompletionSignalForPr() { return { ok: false, reason: 'missing-build-completion-signal' }; } export function readPrBuilderProvenance() { return { ok: false, reason: 'missing-builder-provenance' }; } export function readLaunchRequestStatusFromLedger() { return { ok: false, reason: 'fixture' }; } export function readLatestWorkerRunStatusFromLedger() { return null; } export function resolveSessionLedgerReadTarget() { return null; } export const readActiveDagRunsForPlanAsync = async (...args) => readActiveDagRunsForPlan(...args); export const readBuildCompletionProducerEvidenceAsync = async (...args) => readBuildCompletionProducerEvidence(...args); export const readBuildCompletionSignalForPrAsync = async (...args) => readBuildCompletionSignalForPr(...args); export const readPrBuilderProvenanceAsync = async (...args) => readPrBuilderProvenance(...args); export const readLaunchRequestSnapshotFromLedgerAsync = async () => ({ ok: false, reason: 'fixture' }); export const readLaunchRequestObservationFromLedgerAsync = async () => ({ state: 'unknown', value: null }); export const readLaunchRequestStatusFromLedgerAsync = async (...args) => readLaunchRequestStatusFromLedger(...args); export const readLatestWorkerRunStatusFromLedgerAsync = async (...args) => readLatestWorkerRunStatusFromLedger(...args);",
    'fixture:stale-drift': "export function shouldSkipReviewerForStaleDrift() { return null; }",
    'fixture:watcher-fail-loud': "export async function signalMalformedTitleFailure() { throw new Error('unexpected malformed title'); }",
    'fixture:watcher-reviewer-pool': "export function compareReviewerDispatchCandidates() { return 0; } export function countActiveReviewerSpawnsByModel() { return new Map(); } export function createDetachedReviewerDispatchTracker() { return { activeCounts: () => new Map(), track: () => {} }; } export function createReviewerLaneState() { return {}; } export function createReviewerMemoryAdmissionSampler() { return { sample: async () => ({ admit: true }) }; } export function reserveReviewerMemoryAdmission() { return () => {}; } export function reviewerDispatchIsFirstPass() { return true; } export async function fetchGeminiCredentialConcurrency() { return null; } export function persistedSpawnReservationSource() { return {}; } export function reviewerDispatchCandidateGeminiSeats(candidate) { return candidate?.requiredGeminiSeats || 1; } export function reviewerDispatchCandidateUsesGemini(candidate) { return String(candidate?.reviewerModel || '').toLowerCase() === 'gemini' || candidate?.pipelineUsesGemini === true; } export function resolveFirstPassReviewerPoolConfig() { return { enabled: false }; } export function resolveReviewLaneConfig() { return { firstPassBurstLimit: 2 }; } export function resolveReviewerMemoryPressureConfig() { return {}; } export async function runBoundedReviewerDispatchQueue() { return { dispatched: 0, skipped: 0 }; } export function sortReviewerDispatchCandidates(items) { return items; } export function reviewerDispatchPassKind() { return 'first-pass'; } export function reviewerDispatchEnqueuedAt(row) { return row?.reviewed_at || null; } export function reviewerDispatchWaitPriority() { return null; } export function reviewerSafetyPassKind() { return 'first-pass'; }",
    'fixture:health-probe': "export function createWatcherHealthProbe() { return { beginTick() { return {}; }, recordOpenPending() {}, recordSpawn() {}, async finishTick() {} }; }",
    'fixture:atomic-write': "export function writeFileAtomic() {}",
    'fixture:gh-cli': "export const GH_LOOKUP_MAX_BUFFER = 26214400; export const GH_LOOKUP_TIMEOUT_MS = 30000; export function buildAllowlistedGhEnv(env = process.env) { return { ...env }; } export async function execGhWithRetry({ execFileImpl, args } = {}) { return execFileImpl('gh', args); } export function isTransientGhError() { return false; } export function parseDate(value) { return value ? new Date(value) : null; } export function parseJsonLines(stdout) { return String(stdout || '').split('\\\\n').filter(Boolean).map((line) => JSON.parse(line)); }",
    'fixture:ama-ham-provenance': "export const HAM_AUDIT_COMMENT_AUTHOR_LOGINS = new Set(); export function hamAuditCommentAuthorMatches() { return false; } export function hamCommitIdentityMatches() { return false; } export function parseCommitTrailers() { return {}; } export function parseCommitTrailerValues() { return {}; } export function parseRemediatedFindingsTrailer() { return null; } export function isHamWorkerTicket() { return false; }",
    'fixture:github-api': "const scenario = globalThis.__githubApiWatcherScenario; export async function fetchPullRequestRollup() { globalThis.__githubApiWatcherRollupCalls = (globalThis.__githubApiWatcherRollupCalls || 0) + 1; return { ...scenario.rollup, labels: [...scenario.rollup.labels] }; } export async function fetchPullRequestHeadAndState() { globalThis.__githubApiWatcherHeadStateCalls = (globalThis.__githubApiWatcherHeadStateCalls || 0) + 1; return { state: scenario.rollup.state, mergedAt: scenario.rollup.mergedAt, closedAt: scenario.rollup.closedAt, headRefOid: scenario.rollup.headRefOid, labels: [...scenario.rollup.labels] }; } export async function fetchPullRequestMergeability() { return { mergeable: scenario.rollup.mergeable, mergeStateStatus: scenario.rollup.mergeStateStatus }; } export async function fetchReviewBodiesForHead() { return []; } export async function fetchSubmittedReviewsForHead() { return []; } export async function dismissStandingChangesRequestedReviewsForHead() { return { attempted: 0, dismissed: [], standing: [] }; } export async function fetchPullRequestCommitSubjects() { return []; }",
  };

  if (Object.prototype.hasOwnProperty.call(simpleStubs, url)) {
    return { format: 'module', shortCircuit: true, source: simpleStubs[url] };
  }

  return nextLoad(url, context);
}
`;
}

test('watcher timeout fixture exports every timeout symbol imported by cli-direct', async () => {
  const loader = await import(`data:text/javascript,${encodeURIComponent(buildWatcherLoaderSource({}))}`);
  const { source } = await loader.load('fixture:reviewer-timeout');
  const fixture = await import(`data:text/javascript,${encodeURIComponent(source)}`);
  const runtime = parse(readFileSync(new URL('../src/adapters/reviewer-runtime/cli-direct/index.mjs', import.meta.url), 'utf8'),
    { ecmaVersion: 'latest', sourceType: 'module' });
  const timeoutImport = runtime.body.find(node => node.type === 'ImportDeclaration'
    && node.source.value === '../../../reviewer-timeout.mjs');
  assert.ok(timeoutImport, 'cli-direct must import its timeout policy');
  for (const specifier of timeoutImport.specifiers) {
    assert.equal(typeof fixture[specifier.imported.name], 'function',
      `fixture:reviewer-timeout is missing ${specifier.imported.name}`);
  }
});

function buildWatcherRegisterSource(loaderPath) {
  return `
import { register } from 'node:module';
register(${JSON.stringify(pathToFileURL(loaderPath).href)}, import.meta.url);
`;
}

function buildWatcherRunnerSource(seedRow = {}) {
  const row = {
    repo: FIXTURE_REPO,
    pr_number: FIXTURE_PR,
    reviewed_at: '2026-06-06T08:01:00.000Z',
    reviewer: 'claude',
    pr_state: 'open',
    review_status: 'posted',
    labels_json: JSON.stringify(['automerge']),
    ...seedRow,
  };
  return `
globalThis.__githubApiWatcherScenario = JSON.parse(process.env.GITHUB_API_WATCHER_SCENARIO || '{}');
const { pollOnce } = await import(${JSON.stringify(fileUrl('src', 'watcher.mjs'))});
const db = globalThis.__githubApiWatcherDb;
db.seedRow(${JSON.stringify(row)});
const octokit = {
  paginate: async () => [],
  rest: {
    repos: { listForOrg: async () => ({ data: [] }) },
    pulls: {
      list: async () => ({ data: [] }),
      get: async (params) => {
        globalThis.__githubApiWatcherHeadStateCalls = (globalThis.__githubApiWatcherHeadStateCalls || 0) + 1;
        const { rollup: pr, conditionalReplay, earlyTerminal } = globalThis.__githubApiWatcherScenario;
        const call = globalThis.__githubApiWatcherHeadStateCalls;
        if (earlyTerminal && call === 1) {
          db.recordEarlyTerminal(${JSON.stringify(row.repo)}, ${JSON.stringify(row.pr_number)}, earlyTerminal);
        }
        if (conditionalReplay && call === 2) {
          if (params.headers?.['if-none-match'] !== '"lifecycle-1"') throw new Error('missing matching lifecycle ETag');
          return { status: 304, headers: {} };
        }
        return { status: 200, headers: { etag: '"lifecycle-' + call + '"' }, data: {
          number: params.pull_number,
          base: { repo: { full_name: params.owner + '/' + params.repo } },
          state: conditionalReplay && call === 1 ? 'open' : pr.mergedAt ? 'closed' : pr.state.toLowerCase(),
          merged_at: conditionalReplay && call === 1 ? null : pr.mergedAt, closed_at: pr.closedAt,
          head: { sha: pr.headRefOid }, user: pr.author, labels: pr.labels,
        } };
      },
    },
    issues: {},
  },
};
if (globalThis.__githubApiWatcherScenario.conditionalReplay) {
  const { syncPRLifecycle } = await import(${JSON.stringify(fileUrl('src', 'pr-lifecycle-sync.mjs'))});
  for (let i = 0; i < 2; i++) {
    const result = await syncPRLifecycle(octokit, { syncTriageStatus: async () => {} }, 'code-pr');
    if (result.stillOpen !== 1 || result.merged !== 0) throw new Error('cached open lifecycle changed prematurely');
  }
}
await pollOnce(octokit, {
  healthProbe: {
    beginTick() { return {}; },
    recordOpenPending() {},
    recordSpawn() {},
    async finishTick() {},
  },
});
const rows = db.prepare('SELECT repo, pr_number, pr_state, merged_at, closed_at FROM reviewed_prs ORDER BY pr_number').all();
const { earlyTerminal, rollup } = globalThis.__githubApiWatcherScenario;
if (earlyTerminal && (earlyTerminal === 'closed' || rollup.mergedAt)) {
  const { syncPRLifecycle } = await import(${JSON.stringify(fileUrl('src', 'pr-lifecycle-sync.mjs'))});
  await syncPRLifecycle(octokit, { syncTriageStatus: async () => { throw new Error('Unexpected second closeout'); } }, 'code-pr');
}
console.log(${JSON.stringify(WATCHER_SUMMARY_MARKER)} + JSON.stringify({
  rows,
  terminalSyncPending: db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?')
    .get(${JSON.stringify(row.repo)}, ${JSON.stringify(row.pr_number)}).terminal_sync_pending,
  triage: globalThis.__githubApiWatcherTriage || [],
  headStateCalls: globalThis.__githubApiWatcherHeadStateCalls || 0,
  rollupCalls: globalThis.__githubApiWatcherRollupCalls || 0,
}));
`;
}

function runWatcherScenario(rollup, { seedRow = {}, conditionalReplay = false, earlyTerminal = null } = {}) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'github-api-watcher-'));
  try {
    const loaderPath = path.join(tmp, 'loader.mjs');
    const registerPath = path.join(tmp, 'register.mjs');
    const runnerPath = path.join(tmp, 'runner.mjs');
    writeFileSync(loaderPath, buildWatcherLoaderSource({ rollup, conditionalReplay }), 'utf8');
    writeFileSync(registerPath, buildWatcherRegisterSource(loaderPath), 'utf8');
    writeFileSync(runnerPath, buildWatcherRunnerSource(seedRow), 'utf8');
    const result = spawnSync(process.execPath, ['--import', registerPath, runnerPath], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
      env: {
        ...process.env,
        GITHUB_API_WATCHER_SCENARIO: JSON.stringify({ rollup, conditionalReplay, earlyTerminal }),
      },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const summaryLine = result.stdout
      .split('\n')
      .find((line) => line.startsWith(WATCHER_SUMMARY_MARKER));
    assert.ok(summaryLine, `missing watcher summary marker in output:\n${result.stdout}`);
    return JSON.parse(summaryLine.slice(WATCHER_SUMMARY_MARKER.length));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

test('GraphQL response shape matches the REST union contract', async () => {
  const expected = makeExpectedRollup();
  const { fetchPullRequestRollup } = await importGithubApiFresh();
  const telemetry = makeTelemetrySink();
  const { execFileImpl } = makeGraphqlExecStub(expected);

  const result = await fetchPullRequestRollup(FIXTURE_REPO, FIXTURE_PR, {
    execFileImpl,
    recordApiCallImpl: telemetry.recordApiCallImpl,
  });

  assert.deepEqual(result, expected);
  assert.equal(typeof result.id, 'string');
  assert.equal(typeof result.number, 'number');
  assert.equal(Array.isArray(result.labels), true);
  assert.equal(Array.isArray(result.comments), true);
  assert.equal(Array.isArray(result.reviews), true);
  assert.equal(Array.isArray(result.checks), true);
  assert.deepEqual(telemetry.events.map((entry) => entry.category), ['graphql_pr_rollup']);
});

test('fetchPullRequestCommitSubjects reads only the requested commit tail via GraphQL', async () => {
  const mod = await importGithubApiFresh();
  const telemetry = makeTelemetrySink();
  const calls = [];

  const result = await mod.fetchPullRequestCommitSubjects(FIXTURE_REPO, FIXTURE_PR, {
    limit: 5,
    recordApiCallImpl: telemetry.recordApiCallImpl,
    execFileImpl: async (command, args) => {
      calls.push({ command, args: [...args] });
      assert.equal(command, 'gh');
      const vars = parseGhArgs(args);
      assert.match(String(vars.query || ''), /query PullRequestCommitSubjects/);
      assert.equal(vars.commitLast, '5');
      assert.doesNotMatch(args.join(' '), /pulls\/\d+\/commits/);
      return {
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                commits: {
                  nodes: [
                    { commit: { messageHeadline: 'Harden watcher path', message: 'ignored body' } },
                    { commit: { message: 'Tighten reviewer prompt\n\nBody' } },
                    { commit: { messageHeadline: '' } },
                  ],
                },
              },
            },
          },
        }),
      };
    },
  });

  assert.deepEqual(result, ['Harden watcher path', 'Tighten reviewer prompt']);
  assert.equal(calls.length, 1);
  assert.deepEqual(telemetry.events.map((entry) => entry.category), ['pr_commits']);
});

test('feature flag fallback runs the legacy cluster path and preserves shape', async () => {
  const expected = makeExpectedRollup();
  const graphqlMod = await importGithubApiFresh();
  const graphqlTelemetry = makeTelemetrySink();
  const graphqlExec = makeGraphqlExecStub(expected);
  const graphqlResult = await graphqlMod.fetchPullRequestRollup(FIXTURE_REPO, FIXTURE_PR, {
    execFileImpl: graphqlExec.execFileImpl,
    recordApiCallImpl: graphqlTelemetry.recordApiCallImpl,
  });

  const legacyMod = await importGithubApiFresh({ disableGraphqlRollup: true });
  const legacyTelemetry = makeTelemetrySink();
  const legacyExec = makeLegacyExecStub(expected);
  const legacyResult = await withEnv({ GHO_DISABLE_GRAPHQL_ROLLUP: '1' }, async () => legacyMod.fetchPullRequestRollup(FIXTURE_REPO, FIXTURE_PR, {
    execFileImpl: legacyExec.execFileImpl,
    recordApiCallImpl: legacyTelemetry.recordApiCallImpl,
  }));

  assert.deepEqual(legacyResult, graphqlResult);
  assert.deepEqual(
    legacyTelemetry.events.map((entry) => entry.category),
    ['pr_view', 'comments_list', 'reviews_list', 'checks_list'],
  );
  assert.deepEqual(
    graphqlTelemetry.events.map((entry) => entry.category),
    ['graphql_pr_rollup'],
  );
});

test('fetchReviewBodiesForHead ignores newer non-authoritative verdict bodies', async () => {
  const { fetchReviewBodiesForHead } = await importGithubApiFresh();
  const headSha = 'head-authoritative';
  const calls = [];
  async function execFileImpl(command, args) {
    calls.push({ command, args: [...args] });
    assert.equal(command, 'gh');
    assert.equal(args[0], 'api');
    assert.equal(args[1], '-i');
    assert.match(args[2], new RegExp(`repos/${FIXTURE_REPO}/pulls/${FIXTURE_PR}/reviews`));
    return {
      stdout: `HTTP/1.1 200 OK\nx-ratelimit-resource: core\nx-ratelimit-remaining: 4999\nx-ratelimit-reset: 1780000000\n\n${JSON.stringify([
        {
          user: { login: 'operator-bot' },
          body: '## Verdict\n\nComment only',
          state: 'COMMENTED',
          submitted_at: '2026-06-15T02:20:00.000Z',
          commit_id: headSha,
        },
        {
          user: { login: 'codex-reviewer-lacey' },
          body: '## Verdict\n\nRequest changes',
          state: 'CHANGES_REQUESTED',
          submitted_at: '2026-06-15T02:10:00.000Z',
          commit_id: headSha,
        },
        {
          user: { login: 'codex-reviewer-lacey' },
          body: '## Verdict\n\nComment only',
          state: 'DISMISSED',
          submitted_at: '2026-06-15T02:30:00.000Z',
          commit_id: headSha,
        },
      ])}`,
    };
  }

  const bodies = await fetchReviewBodiesForHead(execFileImpl, FIXTURE_REPO, FIXTURE_PR, headSha, {
    // trusted set carries both observed naming forms; the real review author
    // (`lacey-codex-reviewer`) must be accepted while non-reviewers are ignored.
    authoritativeReviewerLogins: ['lacey-codex-reviewer', 'codex-reviewer-lacey'],
  });

  assert.deepEqual(bodies, ['## Verdict\n\nRequest changes']);
  assert.equal(calls.length, 1);
});

test('fetchReviewBodiesForHead honors deprecated singular authoritativeReviewerLogin filter', async () => {
  const { fetchReviewBodiesForHead } = await importGithubApiFresh();
  const headSha = 'head-singular-filter';
  async function execFileImpl(command, args) {
    assert.equal(command, 'gh');
    assert.equal(args[0], 'api');
    return {
      stdout: `HTTP/1.1 200 OK\nx-ratelimit-resource: core\nx-ratelimit-remaining: 4999\nx-ratelimit-reset: 1780000000\n\n${JSON.stringify([
        {
          user: { login: 'operator-bot' },
          body: '## Verdict\n\nComment only',
          state: 'COMMENTED',
          submitted_at: '2026-06-15T02:20:00.000Z',
          commit_id: headSha,
        },
        {
          user: { login: 'codex-reviewer-lacey' },
          body: '## Verdict\n\nRequest changes',
          state: 'CHANGES_REQUESTED',
          submitted_at: '2026-06-15T02:10:00.000Z',
          commit_id: headSha,
        },
      ])}`,
    };
  }

  const bodies = await fetchReviewBodiesForHead(execFileImpl, FIXTURE_REPO, FIXTURE_PR, headSha, {
    authoritativeReviewerLogin: 'codex-reviewer-lacey',
  });

  assert.deepEqual(bodies, ['## Verdict\n\nRequest changes']);
});

test('fetchReviewBodiesForHead accepts App-bot reviewer logins carrying the [bot] suffix', async () => {
  // Regression: the reviewer GitHub Apps surface as `lacey-codex-reviewer[bot]`
  // in the REST reviews API, but the trusted set is the bare slug. Before the
  // fix, normalizeLogin did not strip `[bot]`, so EVERY legitimate App-bot
  // review was filtered out -> 0 bodies -> verdict '' -> AMA failed closed with
  // `verdict-not-settled-success` on every PR (the gate, which reads GraphQL
  // logins without the suffix, disagreed and reported success).
  const { fetchReviewBodiesForHead } = await importGithubApiFresh();
  const headSha = 'head-app-bot-suffix';
  async function execFileImpl(command, args) {
    assert.equal(command, 'gh');
    assert.equal(args[0], 'api');
    return {
      stdout: `HTTP/1.1 200 OK\nx-ratelimit-resource: core\nx-ratelimit-remaining: 4999\nx-ratelimit-reset: 1780000000\n\n${JSON.stringify([
        {
          user: { login: 'lacey-codex-reviewer[bot]' },
          body: '## Verdict\n\nComment only',
          state: 'COMMENTED',
          submitted_at: '2026-06-15T15:00:00.000Z',
          commit_id: headSha,
        },
      ])}`,
    };
  }

  const bodies = await fetchReviewBodiesForHead(execFileImpl, FIXTURE_REPO, FIXTURE_PR, headSha, {
    // trusted set is the bare slug, as configured/derived — no `[bot]` suffix.
    authoritativeReviewerLogins: ['lacey-codex-reviewer', 'codex-reviewer-lacey'],
  });

  assert.deepEqual(bodies, ['## Verdict\n\nComment only']);
});

test('fetchReviewBodiesForHead still rejects a non-reviewer login that merely ends in [bot]', async () => {
  // Stripping `[bot]` must not widen trust: a different bot login still fails
  // the set-membership check after normalization.
  const { fetchReviewBodiesForHead } = await importGithubApiFresh();
  const headSha = 'head-other-bot';
  async function execFileImpl(command, args) {
    assert.equal(command, 'gh');
    assert.equal(args[0], 'api');
    return {
      stdout: `HTTP/1.1 200 OK\nx-ratelimit-resource: core\nx-ratelimit-remaining: 4999\nx-ratelimit-reset: 1780000000\n\n${JSON.stringify([
        {
          user: { login: 'some-other-app[bot]' },
          body: '## Verdict\n\nComment only',
          state: 'COMMENTED',
          submitted_at: '2026-06-15T15:00:00.000Z',
          commit_id: headSha,
        },
      ])}`,
    };
  }

  const bodies = await fetchReviewBodiesForHead(execFileImpl, FIXTURE_REPO, FIXTURE_PR, headSha, {
    authoritativeReviewerLogins: ['lacey-codex-reviewer', 'codex-reviewer-lacey'],
  });

  assert.deepEqual(bodies, []);
});

test('pagination cursor handling returns all comments, reviews, and checks without truncation', async () => {
  const expected = makeLargeExpectedRollup();
  const { fetchPullRequestRollup } = await importGithubApiFresh();
  const { calls, execFileImpl } = makeGraphqlExecStub(expected, { pagination: true });
  const telemetry = makeTelemetrySink();

  const result = await fetchPullRequestRollup(FIXTURE_REPO, FIXTURE_PR, {
    execFileImpl,
    recordApiCallImpl: telemetry.recordApiCallImpl,
  });

  assert.equal(result.comments.length, 150);
  assert.equal(result.reviews.length, 145);
  assert.equal(result.checks.length, 135);
  assert.equal(calls.length, 4);
  assert.deepEqual(
    calls.map(({ args }) => {
      const query = String(parseGhArgs(args).query || '');
      if (query.includes('query PullRequestRollup(')) return 'rollup';
      if (query.includes('query PullRequestRollupComments(')) return 'comments';
      if (query.includes('query PullRequestRollupReviews(')) return 'reviews';
      if (query.includes('query PullRequestRollupChecks(')) return 'checks';
      return 'unknown';
    }),
    ['rollup', 'comments', 'reviews', 'checks'],
  );
  assert.deepEqual(
    telemetry.events.map((entry) => entry.category),
    ['graphql_pr_rollup', 'graphql_pr_rollup', 'graphql_pr_rollup', 'graphql_pr_rollup'],
  );
});

test('multiplexed pagination does not duplicate exhausted connections while another list continues', async () => {
  const expected = makeAsymmetricExpectedRollup();
  const { fetchPullRequestRollup } = await importGithubApiFresh();
  const { calls, execFileImpl } = makeAsymmetricPaginationExecStub(expected);

  const result = await fetchPullRequestRollup(FIXTURE_REPO, FIXTURE_PR, {
    execFileImpl,
    recordApiCallImpl: () => {},
  });

  assert.equal(result.comments.length, 50);
  assert.equal(result.reviews.length, 250);
  assert.equal(result.checks.length, 25);
  assert.equal(new Set(result.comments.map((comment) => comment.id)).size, 50);
  assert.equal(new Set(result.reviews.map((review) => review.id)).size, 250);
  assert.equal(new Set(result.checks.map((check) => check.name)).size, 25);
  assert.equal(calls.length, 3);
  assert.deepEqual(
    calls.map(({ args }) => {
      const query = String(parseGhArgs(args).query || '');
      if (query.includes('query PullRequestRollup(')) return 'rollup';
      if (query.includes('query PullRequestRollupReviews(')) return 'reviews';
      return 'unknown';
    }),
    ['rollup', 'reviews', 'reviews'],
  );
});

test('complexity fallback switches to metadata plus per-list pagination without replaying page one', async () => {
  const expected = makeLargeExpectedRollup();
  const { fetchPullRequestRollup } = await importGithubApiFresh();
  const { calls, execFileImpl } = makeComplexityFallbackExecStub(expected);

  const result = await fetchPullRequestRollup(FIXTURE_REPO, FIXTURE_PR, {
    execFileImpl,
    recordApiCallImpl: () => {},
  });

  assert.equal(result.comments.length, 150);
  assert.equal(result.reviews.length, 145);
  assert.equal(result.checks.length, 135);
  assert.equal(result.baseRefOid, expected.baseRefOid);
  assert.match(parseGhArgs(calls[1].args).query, /\bbaseRefOid\b/);
  assert.deepEqual(
    calls.map(({ args }) => {
      const vars = parseGhArgs(args);
      const query = String(vars.query || '');
      if (query.includes('query PullRequestRollupMetadata(')) return 'metadata';
      if (query.includes('query PullRequestRollupComments(')) return 'comments';
      if (query.includes('query PullRequestRollupReviews(')) return 'reviews';
      if (query.includes('query PullRequestRollupChecks(')) return 'checks';
      if (query.includes('query PullRequestRollup(')) return 'rollup';
      return 'unknown';
    }),
    ['rollup', 'metadata', 'comments', 'comments', 'reviews', 'reviews', 'checks', 'checks'],
  );
});

test('complexity fallback also triggers on structured GraphQL error types', async () => {
  const expected = makeExpectedRollup();
  const { fetchPullRequestRollup } = await importGithubApiFresh();
  const { calls, execFileImpl } = makeStructuredComplexityFallbackExecStub(expected);

  const result = await fetchPullRequestRollup(FIXTURE_REPO, FIXTURE_PR, {
    execFileImpl,
    recordApiCallImpl: () => {},
  });

  assert.equal(result.comments.length, expected.comments.length);
  assert.equal(result.reviews.length, expected.reviews.length);
  assert.equal(result.checks.length, expected.checks.length);
  assert.deepEqual(
    calls.map(({ args }) => {
      const query = String(parseGhArgs(args).query || '');
      if (query.includes('query PullRequestRollupMetadata(')) return 'metadata';
      if (query.includes('query PullRequestRollupComments(')) return 'comments';
      if (query.includes('query PullRequestRollupReviews(')) return 'reviews';
      if (query.includes('query PullRequestRollupChecks(')) return 'checks';
      if (query.includes('query PullRequestRollup(')) return 'rollup';
      return 'unknown';
    }),
    ['rollup', 'metadata', 'comments', 'reviews', 'checks'],
  );
});

test('structured non-complexity GraphQL errors do not trigger per-list amplification', async () => {
  const mod = await importGithubApiFresh();
  assert.equal(
    mod.__test__.isGraphqlComplexityError({
      graphqlErrors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }],
      message: 'API rate limit exceeded',
    }),
    false,
  );
  assert.equal(
    mod.__test__.isGraphqlComplexityError({
      graphqlErrors: [{ type: 'RESOURCE_NOT_ACCESSIBLE', message: 'Resource not accessible by integration' }],
      message: 'Resource not accessible by integration',
    }),
    false,
  );
  assert.equal(
    mod.__test__.isGraphqlComplexityError({
      graphqlErrors: [{ type: 'MAX_NODE_LIMIT_EXCEEDED', message: 'rollup too large' }],
      message: 'rollup too large',
    }),
    true,
  );
});

test('regex complexity fallback recognizes execFile-shaped gh HTTP stderr', async () => {
  const mod = await importGithubApiFresh();
  assert.equal(
    mod.__test__.isGraphqlComplexityError(new Error('Query exceeds complexity limit')),
    false,
  );

  const statusError = new Error('Query exceeds complexity limit');
  statusError.stderr = 'HTTP 400: GraphQL query exceeds complexity limit';
  assert.equal(
    mod.__test__.isGraphqlComplexityError(statusError),
    true,
  );
});

test('gh invocations reuse GITHUB_TOKEN as GH_TOKEN when no gh token is set', async () => {
  const mod = await importGithubApiFresh();
  await withEnv({
    GH_TOKEN: undefined,
    GITHUB_TOKEN: 'github-token-for-watcher',
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
    NODE_EXTRA_CA_CERTS: '/tmp/corp-ca.pem',
    SSL_CERT_FILE_BUNDLE: '/tmp/legacy-ca.pem',
    ANTHROPIC_API_KEY: 'do-not-forward',
  }, async () => {
    await mod.__test__.runGraphql(async (_command, _args, options) => {
      assert.equal(options.env.GH_TOKEN, 'github-token-for-watcher');
      assert.equal(options.env.LANG, 'en_US.UTF-8');
      assert.equal(options.env.LC_ALL, 'en_US.UTF-8');
      assert.equal(options.env.NODE_EXTRA_CA_CERTS, '/tmp/corp-ca.pem');
      assert.equal(options.env.SSL_CERT_FILE_BUNDLE, '/tmp/legacy-ca.pem');
      assert.equal(options.env.ANTHROPIC_API_KEY, undefined);
      return { stdout: JSON.stringify({ data: { repository: { pullRequest: {} } } }) };
    }, 'query Empty { rateLimit { cost } }', {});
  });
});

test('execGhJson rejects gh api --paginate with a clear local error', async () => {
  const mod = await importGithubApiFresh();
  await assert.rejects(
    () => mod.__test__.execGhJson(async () => {
      throw new Error('exec should not be called');
    }, ['api', 'repos/laceyenterprises/agent-os/pulls', '--paginate']),
    /does not support `gh api --paginate`/,
  );
});

test('execGhJson retries transient gh subprocess timeouts before escalating', async () => {
  await withEnv({ AGENT_OS_GH_API_EXEC_RETRY_BACKOFF_MS: '0' }, async () => {
    const mod = await importGithubApiFresh();
    const calls = [];
    const timeoutErr = Object.assign(new Error('Command failed after timeout'), {
      killed: true,
      signal: 'SIGKILL',
    });

    const result = await mod.__test__.execGhJson(async (command, args, options) => {
      calls.push({ command, args: [...args], options });
      if (calls.length === 1) throw timeoutErr;
      return {
        stdout: 'HTTP/1.1 200 OK\nx-ratelimit-resource: core\nx-ratelimit-remaining: 4999\n\n{"ok":true}',
      };
    }, ['api', 'repos/laceyenterprises/adversarial-review/pulls/834']);

    assert.deepEqual(result, { ok: true });
    assert.equal(calls.length, 2);
    assert.deepEqual(calls.map(({ args }) => args.slice(0, 2)), [['api', '-i'], ['api', '-i']]);
    assert.equal(calls[0].options.killSignal, 'SIGKILL');
  });
});

test('parseGhApiHttpEnvelope normalizes only headers and preserves body text', async () => {
  const { parseGhApiHttpEnvelope } = await import('../src/metered-gh.mjs');
  const body = '{"message":"line\\r\\ninside body"}';
  const parsed = parseGhApiHttpEnvelope(
    `HTTP/2 200\r\nx-ratelimit-resource: core\r\nx-ratelimit-remaining: 4999\r\n\r\n${body}`,
  );

  assert.deepEqual(parsed.headers, {
    'x-ratelimit-resource': 'core',
    'x-ratelimit-remaining': '4999',
  });
  assert.equal(parsed.bodyText, body);
});

test('review context helper fetches only PR metadata and comments', async () => {
  const expected = makeLargeExpectedRollup();
  const firstComments = expected.comments.slice(0, 100);
  const secondComments = expected.comments.slice(100);
  const calls = [];
  const telemetry = makeTelemetrySink();
  const mod = await importGithubApiFresh();

  const result = await mod.fetchPullRequestReviewContext(FIXTURE_REPO, FIXTURE_PR, {
    recordApiCallImpl: telemetry.recordApiCallImpl,
    execFileImpl: async (command, args) => {
      calls.push({ command, args: [...args] });
      assert.equal(command, 'gh');
      const vars = parseGhArgs(args);
      const query = String(vars.query || '');
      assert.match(query, /query PullRequestReviewContext/);
      assert.doesNotMatch(query, /\breviews\(/);
      assert.doesNotMatch(query, /\bcontexts\(/);
      assert.doesNotMatch(query, /\blabels\(/);
      if (!vars.commentsAfter) {
        return {
          stdout: JSON.stringify(buildGraphqlResponse(expected, {
            comments: firstComments,
            commentsHasNextPage: true,
            commentsEndCursor: 'comments-100',
          })),
        };
      }
      assert.equal(vars.commentsAfter, 'comments-100');
      return {
        stdout: JSON.stringify(buildGraphqlResponse(expected, {
          comments: secondComments,
        })),
      };
    },
  });

  assert.equal(result.body, expected.body);
  assert.equal(result.baseRefName, expected.baseRefName);
  assert.equal(result.headRefOid, expected.headRefOid);
  assert.equal(result.comments.length, expected.comments.length);
  assert.equal(result.reviews.length, 0);
  assert.equal(result.checks.length, 0);
  assert.equal(result.labels.length, 0);
  assert.equal(calls.length, 2);
  assert.deepEqual(
    telemetry.events.map((entry) => entry.category),
    ['pr_review_context', 'pr_review_context'],
  );
});

test('adapter-present review context does not require or surface mergeability fields', async () => {
  const expected = makeExpectedRollup();
  const calls = [];
  const telemetry = makeTelemetrySink();
  const mod = await importGithubApiFresh();

  const result = await mod.fetchPullRequestReviewContext(FIXTURE_REPO, FIXTURE_PR, {
    env: { GHA_ADAPTER_BIN: '/fixture/github-adapter' },
    recordApiCallImpl: telemetry.recordApiCallImpl,
    execFileImpl: async (command, args) => {
      calls.push({ command, args: [...args] });
      assert.equal(command, '/fixture/github-adapter');
      assert.equal(args.includes('pr-state'), true);
      const { mergeable, mergeStateStatus, labels, reviews, checks, ...reviewContext } = expected;
      return { stdout: JSON.stringify({ rollup: reviewContext }) };
    },
  });

  assert.equal(result.number, expected.number);
  assert.equal(result.headRefOid, expected.headRefOid);
  assert.equal(result.comments.length, expected.comments.length);
  assert.equal(result.mergeable, null);
  assert.equal(result.mergeStateStatus, null);
  assert.deepEqual(result.labels, []);
  assert.deepEqual(result.reviews, []);
  assert.deepEqual(result.checks, []);
  assert.equal(calls.length, 1);
  assert.deepEqual(telemetry.events, []);
});

test('legacy review context matches GraphQL by leaving labels empty', async () => {
  const expected = makeExpectedRollup();
  const legacyExec = makeLegacyExecStub(expected);
  const mod = await importGithubApiFresh();

  const result = await mod.__test__.fetchLegacyReviewContextWithTelemetry(FIXTURE_REPO, FIXTURE_PR, {
    execFileImpl: legacyExec.execFileImpl,
    recordApiCallImpl: () => {},
  });

  assert.equal(result.comments.length, expected.comments.length);
  assert.equal(result.reviews.length, 0);
  assert.equal(result.checks.length, 0);
  assert.deepEqual(result.labels, []);
});

test('connection pagination fails closed when GitHub repeats the cursor', async () => {
  const mod = await importGithubApiFresh();
  await assert.rejects(
    () => mod.__test__.fetchGraphqlConnectionPages(FIXTURE_REPO, FIXTURE_PR, {
      execFileImpl: async () => ({
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                comments: {
                  nodes: [],
                  pageInfo: {
                    hasNextPage: true,
                    endCursor: 'same-cursor',
                  },
                },
              },
            },
          },
        }),
      }),
      query: 'query Comments {}',
      firstVariable: 'commentsFirst',
      afterVariable: 'commentsAfter',
      startAfter: 'same-cursor',
      extractConnection: (pr) => pr?.comments,
      normalize: (comment) => comment,
      connectionName: 'comments',
    }),
    /cursor did not advance/,
  );
});

test('connection pagination marks partial results when GitHub exceeds the page cap', async () => {
  const mod = await importGithubApiFresh();
  const warnings = [];
  const originalWarn = console.warn;
  let calls = 0;
  console.warn = (message) => warnings.push(String(message));
  try {
    const result = await mod.__test__.fetchGraphqlConnectionPages(FIXTURE_REPO, FIXTURE_PR, {
      execFileImpl: async () => {
        calls += 1;
        return {
          stdout: JSON.stringify({
            data: {
              repository: {
                pullRequest: {
                  comments: {
                    nodes: [{ id: `comment-${calls}` }],
                    pageInfo: {
                      hasNextPage: true,
                      endCursor: `cursor-${calls}`,
                    },
                  },
                },
              },
            },
          }),
        };
      },
      query: 'query Comments {}',
      firstVariable: 'commentsFirst',
      afterVariable: 'commentsAfter',
      extractConnection: (pr) => pr?.comments,
      normalize: (comment) => comment,
      connectionName: 'comments',
    });

    assert.equal(calls, 100);
    assert.equal(result.length, 100);
    assert.equal(result.graphqlTruncated, true);
    assert.deepEqual(result.graphqlTruncatedConnections, ['comments']);
    assert.match(warnings[0], /truncated=true/);

    const rollup = mod.__test__.normalizeRollup(makeExpectedRollup(), { comments: result });
    assert.equal(rollup.truncated, true);
    assert.deepEqual(rollup.truncatedConnections, ['comments']);
  } finally {
    console.warn = originalWarn;
  }
});

test('PR number normalization rejects path-like values before gh invocation', async () => {
  const mod = await importGithubApiFresh();
  assert.equal(mod.__test__.normalizePrNumber('1388'), 1388);
  assert.throws(
    () => mod.__test__.normalizePrNumber('1?foo=bar'),
    /Invalid GitHub PR number/,
  );
});

test('GraphQL payload errors distinguish missing repository from missing pull request', async () => {
  const mod = await importGithubApiFresh();

  assert.throws(
    () => mod.__test__.extractGraphqlPr({ data: { repository: null }, errors: [{ type: 'NOT_FOUND' }] }),
    (err) => err.code === 'graphql_repository_missing'
      && /repository payload missing/.test(err.message)
      && /NOT_FOUND/.test(err.message),
  );

  assert.throws(
    () => mod.__test__.extractGraphqlPr({ data: { repository: { pullRequest: null } } }),
    (err) => err.code === 'graphql_pull_request_missing'
      && /pullRequest payload missing/.test(err.message),
  );
});

test('GraphQL rollup paginates labels beyond the first page', async () => {
  const expected = {
    ...makeExpectedRollup(),
    labels: Array.from({ length: 150 }, (_, index) => ({ name: `label-${index + 1}` })),
  };
  const firstLabels = expected.labels.slice(0, 100);
  const secondLabels = expected.labels.slice(100);
  const calls = [];
  const mod = await importGithubApiFresh();

  const result = await mod.fetchPullRequestRollup(FIXTURE_REPO, FIXTURE_PR, {
    recordApiCallImpl: () => {},
    execFileImpl: async (command, args) => {
      calls.push({ command, args: [...args] });
      const vars = parseGhArgs(args);
      const query = String(vars.query || '');
      if (query.includes('query PullRequestRollup(')) {
        return {
          stdout: JSON.stringify(buildGraphqlResponse(expected, {
            labels: firstLabels,
            labelsHasNextPage: true,
            labelsEndCursor: 'labels-100',
          })),
        };
      }
      assert.match(query, /query PullRequestRollupLabels\(/);
      assert.equal(vars.labelsAfter, 'labels-100');
      return {
        stdout: JSON.stringify(buildGraphqlResponse(expected, {
          labels: secondLabels,
        })),
      };
    },
  });

  assert.equal(result.labels.length, 150);
  assert.equal(result.labels.at(-1).name, 'label-150');
  assert.equal(calls.length, 2);
});

test('legacy fallback reads combined commit statuses', async () => {
  const mod = await importGithubApiFresh();
  const statuses = Array.from({ length: 150 }, (_, index) => ({
    context: `status-${index + 1}`,
    state: 'success',
    updated_at: `2026-06-06T11:${String(index % 60).padStart(2, '0')}:00.000Z`,
  }));
  const calls = [];

  const result = await mod.__test__.fetchLegacyChecks(async (command, args) => {
    calls.push({ command, args: [...args] });
    assert.equal(command, 'gh');
    const joined = args.join(' ');
    if (joined.includes('/check-runs?')) {
      return { stdout: JSON.stringify({ check_runs: [] }) };
    }
    if (joined.includes('/status?') && /[?&]page=1(?:\D|$)/.test(joined)) {
      return { stdout: JSON.stringify({ statuses: statuses.slice(0, 100) }) };
    }
    if (joined.includes('/status?') && /[?&]page=2(?:\D|$)/.test(joined)) {
      return { stdout: JSON.stringify({ statuses: statuses.slice(100) }) };
    }
    throw new Error(`unexpected call ${joined}`);
  }, FIXTURE_REPO, 'abc123def456');

  assert.equal(result.length, 150);
  assert.equal(result.at(-1).name, 'status-150');
  assert.equal(calls.filter(({ args }) => args.join(' ').includes('/status?')).length, 2);
});

test('legacy fallback dedupes checks and follows check-run total_count past short pages', async () => {
  const mod = await importGithubApiFresh();
  const calls = [];

  const result = await mod.__test__.fetchLegacyChecks(async (command, args) => {
    calls.push({ command, args: [...args] });
    assert.equal(command, 'gh');
    const joined = args.join(' ');
    if (joined.includes('/check-runs?') && /[?&]page=1(?:\D|$)/.test(joined)) {
      return {
        stdout: JSON.stringify({
          total_count: 3,
          check_runs: [
            { name: 'ci', conclusion: 'success', completed_at: '2026-06-06T11:00:00.000Z' },
            { name: 'lint', conclusion: 'success', completed_at: '2026-06-06T11:01:00.000Z' },
          ],
        }),
      };
    }
    if (joined.includes('/check-runs?') && /[?&]page=2(?:\D|$)/.test(joined)) {
      return {
        stdout: JSON.stringify({
          total_count: 3,
          check_runs: [
            { name: 'deploy', conclusion: 'success', completed_at: '2026-06-06T11:02:00.000Z' },
          ],
        }),
      };
    }
    if (joined.includes('/status?')) {
      return {
        stdout: JSON.stringify({
          statuses: [
            { context: 'ci', state: 'failure', updated_at: '2026-06-06T11:03:00.000Z' },
            { context: 'legacy-only', state: 'success', updated_at: '2026-06-06T11:04:00.000Z' },
          ],
        }),
      };
    }
    throw new Error(`unexpected call ${joined}`);
  }, FIXTURE_REPO, 'abc123def456');

  assert.deepEqual(result.map((check) => [check.name, check.conclusion]), [
    ['ci', 'success'],
    ['lint', 'success'],
    ['deploy', 'success'],
    ['legacy-only', 'success'],
  ]);
  assert.equal(calls.filter(({ args }) => args.join(' ').includes('/check-runs?')).length, 2);
});

test('legacy fallback propagates commit status pagination failures', async () => {
  const mod = await importGithubApiFresh();
  const statusError = new Error('legacy status API outage');

  await assert.rejects(
    () => mod.__test__.fetchLegacyChecks(async (command, args) => {
      assert.equal(command, 'gh');
      const joined = args.join(' ');
      if (joined.includes('/check-runs?')) {
        return { stdout: JSON.stringify({ check_runs: [] }) };
      }
      if (joined.includes('/status?')) {
        throw statusError;
      }
      throw new Error(`unexpected call ${joined}`);
    }, FIXTURE_REPO, 'abc123def456'),
    /legacy status API outage/,
  );
});

test('GraphQL rollup kill-switch is read at call time', async () => {
  const expected = makeExpectedRollup();
  const mod = await importGithubApiFresh();
  const legacyExec = makeLegacyExecStub(expected);

  process.env.GHO_DISABLE_GRAPHQL_ROLLUP = '1';
  try {
    const result = await mod.fetchPullRequestRollup(FIXTURE_REPO, FIXTURE_PR, {
      execFileImpl: legacyExec.execFileImpl,
      recordApiCallImpl: () => {},
    });
    assert.equal(result.headRefOid, expected.headRefOid);
    assert.equal(legacyExec.calls.length > 0, true);
  } finally {
    delete process.env.GHO_DISABLE_GRAPHQL_ROLLUP;
  }
});

test('head/state helper honors the GraphQL kill-switch with REST fallback', async () => {
  const expected = makeExpectedRollup();
  const mod = await importGithubApiFresh();
  const telemetry = makeTelemetrySink();
  const calls = [];

  await withEnv({ GHO_DISABLE_GRAPHQL_ROLLUP: '0', GH_TOKEN: 'ambient-token' }, async () => {
    const result = await mod.fetchPullRequestHeadAndState(FIXTURE_REPO, FIXTURE_PR, {
      env: { GHO_DISABLE_GRAPHQL_ROLLUP: '1', GH_TOKEN: 'scoped-rest-token' },
      recordApiCallImpl: telemetry.recordApiCallImpl,
      execFileImpl: async (command, args, options) => {
        calls.push({ command, args: [...args] });
        assert.equal(command, 'gh');
        assert.equal(options.env.GH_TOKEN, 'scoped-rest-token');
        const joined = args.join(' ');
        assert.doesNotMatch(joined, /graphql/);
        if (joined === `api -i repos/${FIXTURE_REPO}/pulls/${FIXTURE_PR}`) {
          return {
            stdout: `HTTP/1.1 200 OK\nx-ratelimit-resource: core\nx-ratelimit-remaining: 4999\nx-ratelimit-reset: 1780000000\n\n${JSON.stringify({
              state: 'open',
              merged_at: expected.mergedAt,
              closed_at: expected.closedAt,
              head: { sha: expected.headRefOid },
              user: expected.author,
            })}`,
          };
        }
        if (joined.startsWith(`api -i repos/${FIXTURE_REPO}/issues/${FIXTURE_PR}/labels?`)) {
          return { stdout: `HTTP/1.1 200 OK\nx-ratelimit-resource: core\nx-ratelimit-remaining: 4999\nx-ratelimit-reset: 1780000000\n\n${JSON.stringify(expected.labels)}` };
        }
        throw new Error(`unexpected call ${joined}`);
      },
    });

    assert.deepEqual(result, {
      state: expected.state,
      mergedAt: expected.mergedAt,
      closedAt: expected.closedAt,
      headRefOid: expected.headRefOid,
      author: expected.author,
      labels: expected.labels,
    });
  });

  assert.equal(calls.length, 2);
  assert.deepEqual(telemetry.events.map((entry) => entry.category), ['pr_head_state']);
});

test('head/state helper uses the lightweight GraphQL query and telemetry category', async () => {
  const expected = makeExpectedRollup();
  const mod = await importGithubApiFresh();
  const telemetry = makeTelemetrySink();
  const { calls, execFileImpl } = makeGraphqlExecStub(expected);

  const result = await mod.fetchPullRequestHeadAndState(FIXTURE_REPO, FIXTURE_PR, {
    execFileImpl,
    recordApiCallImpl: telemetry.recordApiCallImpl,
  });

  assert.deepEqual(result, {
    state: expected.state,
    mergedAt: expected.mergedAt,
    closedAt: expected.closedAt,
    headRefOid: expected.headRefOid,
    author: expected.author,
    labels: expected.labels,
  });
  const vars = parseGhArgs(calls[0].args);
  assert.match(String(vars.query || ''), /query PullRequestHeadState/);
  assert.match(String(vars.query || ''), /author\s*{\s*login\s*}/);
  assert.deepEqual(telemetry.events.map((entry) => entry.category), ['pr_head_state']);
});

test('head/state helper skips labels for fast head probes', async () => {
  const expected = makeExpectedRollup();
  const mod = await importGithubApiFresh();
  const calls = [];

  const result = await mod.fetchPullRequestHeadAndState(FIXTURE_REPO, FIXTURE_PR, {
    withLabels: false,
    recordApiCallImpl: () => {},
    execFileImpl: async (command, args) => {
      calls.push({ command, args: [...args] });
      assert.equal(command, 'gh');
      const vars = parseGhArgs(args);
      const query = String(vars.query || '');
      assert.match(query, /query PullRequestHeadOnly/);
      assert.match(query, /author\s*{\s*login\s*}/);
      assert.doesNotMatch(query, /\blabels\(/);
      return { stdout: JSON.stringify(buildGraphqlResponse(expected)) };
    },
  });

  assert.deepEqual(result, {
    state: expected.state,
    mergedAt: expected.mergedAt,
    closedAt: expected.closedAt,
    headRefOid: expected.headRefOid,
    author: expected.author,
    labels: [],
  });
  assert.equal(calls.length, 1);
});

test('head/state helper paginates labels beyond the first page', async () => {
  const expected = {
    ...makeExpectedRollup(),
    labels: Array.from({ length: 125 }, (_, index) => ({ name: `live-label-${index + 1}` })),
  };
  const firstLabels = expected.labels.slice(0, 100);
  const secondLabels = expected.labels.slice(100);
  const calls = [];
  const mod = await importGithubApiFresh();
  const telemetry = makeTelemetrySink();

  const result = await mod.fetchPullRequestHeadAndState(FIXTURE_REPO, FIXTURE_PR, {
    env: { GH_TOKEN: 'scoped-graphql-token' },
    recordApiCallImpl: telemetry.recordApiCallImpl,
    execFileImpl: async (command, args, options) => {
      calls.push({ command, args: [...args] });
      assert.equal(command, 'gh');
      assert.equal(options.env.GH_TOKEN, 'scoped-graphql-token');
      const vars = parseGhArgs(args);
      const query = String(vars.query || '');
      if (query.includes('query PullRequestHeadState(')) {
        return {
          stdout: JSON.stringify(buildGraphqlResponse(expected, {
            labels: firstLabels,
            labelsHasNextPage: true,
            labelsEndCursor: 'head-labels-100',
          })),
        };
      }
      assert.match(query, /query PullRequestRollupLabels\(/);
      assert.equal(vars.labelsAfter, 'head-labels-100');
      return {
        stdout: JSON.stringify(buildGraphqlResponse(expected, {
          labels: secondLabels,
        })),
      };
    },
  });

  assert.equal(result.labels.length, 125);
  assert.equal(result.labels.at(-1).name, 'live-label-125');
  assert.equal(calls.length, 2);
  assert.deepEqual(
    telemetry.events.map((entry) => entry.category),
    ['pr_head_state', 'pr_head_state'],
  );
});

test('watcher lifecycle still finalizes a merge recorded before its poll', () => {
  const rollup = {
    ...makeExpectedRollup(),
    state: 'open',
    mergedAt: '2026-06-06T08:45:00.000Z',
    labels: [{ name: 'automerge' }],
  };
  const summary = runWatcherScenario(rollup, { seedRow: { pr_state: 'merged', terminal_sync_pending: 1 } });

  assert.equal(summary.terminalSyncPending, 0);
  assert.deepEqual(summary.rows, [{
    repo: FIXTURE_REPO,
    pr_number: FIXTURE_PR,
    pr_state: 'merged',
    merged_at: '2026-06-06T08:45:00.000Z',
    closed_at: null,
  }]);
  assert.deepEqual(summary.triage, [{
    subjectRef: {
      domainId: 'code-pr',
      subjectExternalId: `${FIXTURE_REPO}#${FIXTURE_PR}`,
      revisionRef: rollup.headRefOid,
      linearTicketId: null,
      labels: ['automerge'],
    },
    state: 'finalized',
  }]);
  assert.equal(summary.headStateCalls, 1);
  assert.equal(summary.rollupCalls, 0);
});

for (const state of ['merged', 'closed']) {
  test(`watcher lifecycle clears a concurrent early ${state} write in the terminal mark`, () => {
    const summary = runWatcherScenario({
      ...makeExpectedRollup(),
      state: 'closed',
      mergedAt: state === 'merged' ? '2026-06-06T08:45:00.000Z' : null,
      closedAt: '2026-06-06T08:45:00.000Z',
    }, { earlyTerminal: state });
    assert.equal(summary.rows[0].pr_state, state);
    assert.equal(summary.terminalSyncPending, 0);
    assert.equal(summary.headStateCalls, 1);
    assert.deepEqual(summary.triage.map(entry => entry.state), [state === 'merged' ? 'finalized' : 'halted']);
  });
}

test('watcher close finalization preserves a concurrent merge and its pending closeout', () => {
  const summary = runWatcherScenario({
    ...makeExpectedRollup(), state: 'closed', mergedAt: null, closedAt: '2026-06-06T08:45:00.000Z',
  }, { earlyTerminal: 'merged' });
  assert.equal(summary.rows[0].pr_state, 'merged');
  assert.equal(summary.rows[0].closed_at, null);
  assert.equal(summary.terminalSyncPending, 1);
});

test('watcher lifecycle clears an early close on verified reopen', () => {
  const summary = runWatcherScenario({
    ...makeExpectedRollup(), state: 'open', mergedAt: null, closedAt: null,
  }, { seedRow: { pr_state: 'closed', terminal_sync_pending: 1, closed_at: '2026-06-06T08:45:00.000Z' } });
  assert.equal(summary.rows[0].pr_state, 'open');
  assert.equal(summary.rows[0].closed_at, null);
  assert.equal(summary.terminalSyncPending, 0);
  assert.deepEqual(summary.triage, []);
});

test('watcher lifecycle sync uses the owning domain when PRs close unmerged', () => {
  const rollup = {
    ...makeExpectedRollup(),
    state: 'closed',
    mergedAt: null,
    closedAt: '2026-06-06T08:46:00.000Z',
    labels: [{ name: 'operator-paused' }],
  };
  const summary = runWatcherScenario(rollup, {
    seedRow: {
      domain_id: 'security-pr',
      subject_external_id: `${FIXTURE_REPO}#${FIXTURE_PR}`,
      revision_ref: 'sha-before-close',
    },
  });

  assert.deepEqual(summary.rows, [{
    repo: FIXTURE_REPO,
    pr_number: FIXTURE_PR,
    pr_state: 'closed',
    merged_at: null,
    closed_at: '2026-06-06T08:46:00.000Z',
  }]);
  assert.deepEqual(summary.triage, [{
    subjectRef: {
      domainId: 'security-pr',
      subjectExternalId: `${FIXTURE_REPO}#${FIXTURE_PR}`,
      revisionRef: rollup.headRefOid,
      linearTicketId: null,
      labels: ['operator-paused'],
    },
    state: 'halted',
  }]);
  assert.equal(summary.headStateCalls, 1);
  assert.equal(summary.rollupCalls, 0);
});

test('transient-empty statusCheckRollup falls back to REST check cross-check', async () => {
  // Regression for the 2026-08-13 hammer fail-close (PR #5324): the GraphQL
  // statusCheckRollup lags right after a remediation head push and returns zero
  // contexts while the REST check-runs API for the same head is already green.
  const expected = makeExpectedRollup();
  const { fetchPullRequestRollup } = await importGithubApiFresh();
  const head = expected.headRefOid;
  const restCheckBody = JSON.stringify({
    check_runs: expected.checks.map((check) => ({
      name: check.name,
      conclusion: check.conclusion,
      completed_at: check.completedAt,
    })),
  });
  async function execFileImpl(command, args) {
    assert.equal(command, 'gh');
    const joined = args.join(' ');
    if (args.includes('graphql')) {
      // GraphQL rollup reports ZERO checks; PR + headRefOid otherwise present.
      return { stdout: JSON.stringify(buildGraphqlResponse(expected, { checks: [] })) };
    }
    if (joined.startsWith(`api -i repos/${FIXTURE_REPO}/commits/${head}/check-runs?`)) {
      return { stdout: `HTTP/1.1 200 OK\nx-ratelimit-resource: core\nx-ratelimit-remaining: 4999\nx-ratelimit-reset: 1780000000\n\n${restCheckBody}` };
    }
    if (joined.startsWith(`api repos/${FIXTURE_REPO}/commits/${head}/check-runs?`)) {
      return { stdout: restCheckBody };
    }
    if (joined.startsWith(`api -i repos/${FIXTURE_REPO}/commits/${head}/status?`)) {
      return { stdout: 'HTTP/1.1 200 OK\nx-ratelimit-resource: core\nx-ratelimit-remaining: 4999\nx-ratelimit-reset: 1780000000\n\n{"statuses":[]}' };
    }
    if (joined.startsWith(`api repos/${FIXTURE_REPO}/commits/${head}/status?`)) {
      return { stdout: '{"statuses":[]}' };
    }
    throw new Error(`Unexpected gh invocation: ${joined}`);
  }
  const result = await fetchPullRequestRollup(FIXTURE_REPO, FIXTURE_PR, {
    env: {},
    execFileImpl,
    recordApiCallImpl: () => {},
  });
  assert.equal(
    result.checks.length,
    expected.checks.length,
    'REST cross-check should populate checks when the GraphQL rollup is transiently empty',
  );
  assert.deepEqual(
    result.checks.map((check) => check.name).sort(),
    expected.checks.map((check) => check.name).sort(),
  );
});

test('transient-empty statusCheckRollup propagates REST cross-check failures', async () => {
  const expected = makeExpectedRollup();
  const { fetchPullRequestRollup } = await importGithubApiFresh();
  const head = expected.headRefOid;

  await assert.rejects(
    () => fetchPullRequestRollup(FIXTURE_REPO, FIXTURE_PR, {
      env: {},
      recordApiCallImpl: () => {},
      execFileImpl: async (command, args) => {
        assert.equal(command, 'gh');
        const joined = args.join(' ');
        if (args.includes('graphql')) {
          return { stdout: JSON.stringify(buildGraphqlResponse(expected, { checks: [] })) };
        }
        if (joined.startsWith(`api -i repos/${FIXTURE_REPO}/commits/${head}/check-runs?`)) {
          throw new Error('REST check-runs API outage');
        }
        throw new Error(`Unexpected gh invocation: ${joined}`);
      },
    }),
    /REST check-runs API outage/,
  );
});

test('genuinely-empty checks stay empty when both GraphQL and REST report none', async () => {
  const expected = makeExpectedRollup();
  const { fetchPullRequestRollup } = await importGithubApiFresh();
  const head = expected.headRefOid;
  async function execFileImpl(command, args) {
    assert.equal(command, 'gh');
    const joined = args.join(' ');
    if (args.includes('graphql')) {
      return { stdout: JSON.stringify(buildGraphqlResponse(expected, { checks: [] })) };
    }
    if (joined.includes(`commits/${head}/check-runs`)) {
      const body = JSON.stringify({ check_runs: [] });
      return { stdout: joined.startsWith('api -i') ? `HTTP/1.1 200 OK\nx-ratelimit-remaining: 4999\nx-ratelimit-reset: 1780000000\n\n${body}` : body };
    }
    if (joined.includes(`commits/${head}/status`)) {
      const body = '{"statuses":[]}';
      return { stdout: joined.startsWith('api -i') ? `HTTP/1.1 200 OK\nx-ratelimit-remaining: 4999\nx-ratelimit-reset: 1780000000\n\n${body}` : body };
    }
    throw new Error(`Unexpected gh invocation: ${joined}`);
  }
  const result = await fetchPullRequestRollup(FIXTURE_REPO, FIXTURE_PR, {
    env: {},
    execFileImpl,
    recordApiCallImpl: () => {},
  });
  assert.equal(result.checks.length, 0, 'no false checks when REST also reports none');
});

test('gh subprocess calls carry a bounded timeout + SIGKILL (no-hang guard)', async () => {
  // Regression for the 2026-08-13 adversarial-watcher wedge: a no-timeout gh call
  // froze the event loop for 30+ min. Every gh exec must be time-bounded so a
  // hung gh rejects instead of awaiting forever.
  const { fetchPullRequestMergeability } = await importGithubApiFresh();
  let ghOptions = null;
  async function execFileImpl(command, args, options) {
    if (command === 'gh') {
      ghOptions = options;
      return { stdout: JSON.stringify({ mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }) };
    }
    throw new Error(`adapter path disabled in test: ${command}`);
  }
  const result = await fetchPullRequestMergeability(FIXTURE_REPO, FIXTURE_PR, {
    env: {},
    execFileImpl,
    recordApiCallImpl: () => {},
  });
  assert.equal(result.mergeStateStatus, 'CLEAN');
  assert.ok(ghOptions, 'gh execFile options should be passed');
  assert.equal(typeof ghOptions.timeout, 'number');
  assert.ok(ghOptions.timeout > 0, 'gh calls must carry a positive timeout so a hung gh cannot wedge the watcher');
  assert.equal(ghOptions.killSignal, 'SIGKILL');
});

test('mergeability sampling retries transient gh subprocess timeouts', async () => {
  await withEnv({ AGENT_OS_GH_API_EXEC_RETRY_BACKOFF_MS: '0' }, async () => {
    const { fetchPullRequestMergeability } = await importGithubApiFresh();
    const calls = [];
    const timeoutErr = Object.assign(new Error('Command failed after timeout'), {
      killed: true,
      signal: 'SIGKILL',
    });

    const result = await fetchPullRequestMergeability(FIXTURE_REPO, FIXTURE_PR, {
      env: { AGENT_OS_GITHUB_ADAPTER_AUTO_DISCOVERY: '0' },
      recordApiCallImpl: () => {},
      execFileImpl: async (command, args, options) => {
        calls.push({ command, args: [...args], options });
        if (calls.length === 1) throw timeoutErr;
        return { stdout: JSON.stringify({ mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }) };
      },
    });

    assert.deepEqual(result, { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].options.killSignal, 'SIGKILL');
  });
});

test('lifecycle sync replays a matched 304 before a fresh merged response settles the row', () => {
  const rollup = { ...makeExpectedRollup(), state: 'closed',
    mergedAt: '2026-06-06T08:45:00.000Z', labels: [{ name: 'automerge' }] };
  const summary = runWatcherScenario(rollup, { conditionalReplay: true });
  assert.equal(summary.headStateCalls, 3);
  assert.equal(summary.rows[0].pr_state, 'merged');
  assert.equal(summary.rows[0].merged_at, rollup.mergedAt);
  assert.equal(summary.triage.length, 1);
  assert.equal(summary.triage[0].state, 'finalized');
});
