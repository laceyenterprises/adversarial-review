import { FakeClock, underMaxLoad } from './helpers/load-time-kit.mjs';
import './helpers/load-aware-timeout-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import nodeFs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { openFinalizationQueueStore } from '../src/finalization/queue-store.mjs';
import { resolveQueueOwnerAdapter } from '../src/finalization/queue-owner.mjs';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { followUpJobFilePrefix } from '../src/follow-up-job-names.mjs';

import {
  buildAdversarialGateSnapshot,
  pickAdversarialGateStatus,
  projectAdversarialGateStatus,
  pruneGateRecordsForPR,
  publishAdversarialGateStatus,
} from '../src/adversarial-gate-status.mjs';
import { DEFAULT_ADVERSARIAL_GATE_CONTEXT } from '../src/adversarial-gate-context.mjs';

const ADVERSARIAL_GATE_CONTEXT = DEFAULT_ADVERSARIAL_GATE_CONTEXT;
import {
  claimNextFollowUpJob,
  createFollowUpJob,
  isSettledReviewJob,
} from '../src/follow-up-jobs.mjs';
import {
  handlePostedReviewRow as handlePostedReviewRowImpl,
  maybeDispatchAmaClosureFor as maybeDispatchAmaClosureForImpl,
  maybeInlineFinalHammerAfterReview as maybeInlineFinalHammerAfterReviewImpl,
  resolveMergeAgentCoexistenceForWatcher as resolveMergeAgentCoexistenceForWatcherImpl,
  shouldInlineFinalHammerAfterReview,
} from '../src/watcher.mjs';
import {
  DEFAULT_AMA_CLOSURE_OPERATION_TIMEOUT_MS,
  fetchMergedProtectiveDependentsForPr,
} from '../src/ama-closure-orchestration.mjs';
import { AMA_HAMMER_BACKGROUND_REASON, amaHammerBackgroundKey, createAmaHammerBackgroundQueue } from '../src/ama-hammer-background-dispatch.mjs';
import { ensureReviewStateSchema, openReviewStateDb } from '../src/review-state.mjs';
import { runDaemonCleanMergeAttempt } from '../src/daemon-clean-merge.mjs';
import { createNoProgressLaneGate } from '../src/posted-review-row.mjs';
import { resetConfigCache } from '../src/config-loader.mjs';
import { isEligibleForAmaClosure } from '../src/ama/eligibility.mjs';
import { acquireDaemonMergeLease, acquireMergeLease, readMergeLeaseWaiters } from '../src/ama/merge-lease.mjs';
import { HANDOFF_EVENTS } from '../src/handoff-telemetry.mjs';
import { normalizeReviewVerdict as normalizeReviewVerdictCompat } from '../src/review-verdict.mjs';
import { REREVIEW_CI_BLOCKED_STATUS } from '../src/review-statuses.mjs';

import { closureGateMergeability } from '../src/github-mergeability.mjs';
import { loadDomainConfig } from '../src/domain-config.mjs';
import { resolveMergeAuthorityConfigFromDomain } from '../src/domain-policy.mjs';
import { execGhWithRetry } from '../src/gh-cli.mjs';
import { meteredExecFileSync } from '../src/metered-gh.mjs';
import { createGithubOwnerTokenSelector, githubOwnerTokens } from '../src/github-owner-token.mjs';

function observedFromShared(shared, cfg = { eligibility: { riskClasses: ['low'] }, branchProtection: { required: false } }) {
  const pr = shared.snapshot.observations.pr.value;
  return { reviewState: shared.snapshot.observations.reviews.value,
    prMetadata: { headSha: shared.decision.head, isOpen: pr.state.toUpperCase() === 'OPEN',
      isDraft: pr.isDraft, mergeableState: closureGateMergeability(pr),
      statusCheckRollup: shared.snapshot.observations.checks.value.rollup, labels: pr.labels,
      branchProtection: { requiredContexts: [] } }, cfg, options: {} };
}

const withWatcherRoot = (fn) => (options) => fn({
  rootDir: mkdtempSync(path.join(tmpdir(), 'adversarial-gate-status-watcher-')),
  ...options,
});
const handlePostedReviewRow = withWatcherRoot(handlePostedReviewRowImpl);
const maybeDispatchAmaClosureFor = withWatcherRoot(maybeDispatchAmaClosureForImpl);
const maybeInlineFinalHammerAfterReview = withWatcherRoot(maybeInlineFinalHammerAfterReviewImpl);
const resolveMergeAgentCoexistenceForWatcher = withWatcherRoot(resolveMergeAgentCoexistenceForWatcherImpl);

// Pin AMA enabled/disabled for a test body regardless of the host's live
// config.local.yaml (which may set roles.adversarial.merge_authority.enabled).
// The env alias overrides config; resetConfigCache forces the cached loader to
// re-read. Restores the prior value + cache on exit.
async function withMergeAuthorityEnabled(enabled, fn) {
  const KEY = 'AGENT_OS_ROLES_ADVERSARIAL_MERGE_AUTHORITY_ENABLED';
  const prev = process.env[KEY];
  process.env[KEY] = enabled ? 'true' : 'false';
  resetConfigCache();
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env[KEY];
    else process.env[KEY] = prev;
    resetConfigCache();
  }
}

function makeReviewRow(overrides = {}) {
  return {
    repo: 'laceyenterprises/adversarial-review',
    pr_number: 53,
    pr_state: 'open',
    review_status: 'posted',
    ...overrides,
  };
}

function makeJob(overrides = {}) {
  return {
    jobId: 'job-53',
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 53,
    status: 'completed',
    reviewBody: '## Summary\nLooks fine.\n## Verdict\nComment only',
    remediationPlan: {
      currentRound: 1,
      maxRounds: 1,
    },
    reReview: {
      requested: false,
    },
    ...overrides,
  };
}

function makeOperatorApproval(overrides = {}) {
  return {
    actor: 'fixture-operator',
    createdAt: '2026-05-07T18:05:00.000Z',
    labelEventId: 'evt-operator-approved',
    labelEventNodeId: 'LE_operator_approved',
    headSha: 'abc123',
    codeScopedAt: '2026-05-07T18:00:00.000Z',
    ...overrides,
  };
}

test('merged dependent lookup routes the credential by repo and preserves GET argv', async (t) => {
  const routedRepos = [];
  const selector = createGithubOwnerTokenSelector({
    readHomeOwner: () => 'example-org',
    mint: async ({ repo }) => {
      routedRepos.push(repo);
      return { token: 'fixture-other' };
    },
  });
  t.mock.method(githubOwnerTokens, 'routedOwner', selector.routedOwner);
  t.mock.method(githubOwnerTokens, 'select', selector.select);

  for (const [repo, expectedCredential] of [
    ['other-org/example-repo', 'fixture-other'],
    ['example-org/example-repo', 'fixture-default'],
  ]) {
    const calls = [];
    const dependents = await fetchMergedProtectiveDependentsForPr({
      repo,
      prNumber: 11,
      cacheTtlMs: 0,
      logger: { warn() {} },
      execGhWithRetryImpl: options => execGhWithRetry({
        ...options,
        env: { GH_TOKEN: 'fixture-default', GH_CODEX_REVIEWER_TOKEN: 'fixture-default' },
      }),
      execFileImpl: async (command, args, { env }) => {
        calls.push({ command, args, credentialMatches: env.GH_TOKEN === expectedCredential });
        return {
          stdout: JSON.stringify({
            items: [{
              number: 12,
              state: 'closed',
              pull_request: { merged_at: '2025-01-01T12:00:00Z' },
              body: 'Protects-Against-Unsafe-Merge-Until-PR: #11',
            }],
          }),
        };
      },
    });
    const query = `repo:${repo} is:pr is:merged "Protects-Against-Unsafe-Merge-Until-PR" 11`;
    assert.deepEqual(calls, [{
      command: 'gh',
      args: ['api', `search/issues?q=${encodeURIComponent(query)}&per_page=50`],
      credentialMatches: true,
    }], repo);
    assert.deepEqual(dependents.map(dependent => dependent.prNumber), [12]);
  }
  assert.deepEqual(routedRepos, ['other-org/example-repo']);
});

test('a rejected protective search credential re-mints for the same repository', async t => {
  const repo = 'other-org/auth-retry';
  const mints = [];
  const selector = createGithubOwnerTokenSelector({ readHomeOwner: () => 'example-org',
    mint: async ({ repo, force }) => {
      mints.push({ repo, force });
      return { token: force ? 'fixture-retry-refreshed' : 'fixture-retry-rejected' };
    },
  });
  for (const method of ['routedOwner', 'select', 'invalidate']) t.mock.method(githubOwnerTokens, method, selector[method]);
  const attempts = [];
  await fetchMergedProtectiveDependentsForPr({ repo, prNumber: 11, cacheTtlMs: 0,
    execGhWithRetryImpl: options => execGhWithRetry({ ...options,
      env: { GH_TOKEN: 'fixture-default', GH_CODEX_REVIEWER_TOKEN: 'fixture-default' }, log: { warn() {} },
    }),
    execFileImpl: async (_command, args, { env }) => {
      assert.match(args[1], /^search\/issues\?/);
      attempts.push(env.GH_TOKEN);
      if (attempts.length === 1) throw new Error('HTTP 401: Bad credentials');
      return { stdout: '{"items":[]}' };
    },
  });
  assert.deepEqual(attempts, ['fixture-retry-rejected', 'fixture-retry-refreshed']);
  assert.deepEqual(mints, [{ repo, force: false }, { repo, force: true }]);
});

test('sync GitHub search routes an explicit credential target without passing it downstream', t => {
  const repo = 'other-org/sync-search';
  const mints = [];
  const selector = createGithubOwnerTokenSelector({ readHomeOwner: () => 'example-org',
    mintSync: ({ repo }) => { mints.push(repo); return { token: 'fixture-search-sync' }; },
  });
  for (const method of ['routedOwner', 'sync']) t.mock.method(githubOwnerTokens, method, selector[method]);
  const argv = ['api', 'search/issues?q=fixture'];
  const env = { GH_TOKEN: 'fixture-default', GH_CODEX_REVIEWER_TOKEN: 'fixture-default' };
  assert.equal(meteredExecFileSync((command, args, options) => {
    assert.equal(command, 'gh');
    assert.deepEqual(args, argv);
    assert.equal(options.credentialTarget, undefined);
    assert.equal(options.env.GH_TOKEN, 'fixture-search-sync');
    assert.equal(options.env.GITHUB_TOKEN, 'fixture-search-sync');
    return '[]';
  }, 'gh', argv, { env, credentialTarget: repo }), '[]');
  assert.deepEqual(mints, [repo]);
});

test('merged dependent lookup logs search failures and returns no dependents', async () => {
  const repo = 'other-org/example-repo';
  const prNumber = 21;
  const error = 'fixture search failure';
  const warnings = [];
  const dependents = await fetchMergedProtectiveDependentsForPr({
    repo,
    prNumber,
    logger: { warn: message => warnings.push(message) },
    execGhWithRetryImpl: async () => { throw new Error(error); },
  });
  assert.deepEqual(dependents, []);
  assert.match(warnings[0], /protective predecessor dependent lookup failed/);
  assert.deepEqual(JSON.parse(warnings[1]), {
    event: 'ama.protective_predecessor.dependent_lookup_failed',
    repo,
    prNumber,
    error,
  });
});

test('pickAdversarialGateStatus returns success for a settled non-blocking review', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow(),
    latestJob: makeJob(),
  });

  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'review-settled');
});

// ASR-04 — the gate vocabulary for a PR Argus owns.
test('pickAdversarialGateStatus reports an Argus-routed PR as pending, never success', () => {
  // `pending`, not `failure`: the old red check asserted a defect, and there is
  // none -- the PR is simply not this lane's to review. And not `success`, which
  // would publish "the adversarial gate is satisfied" for a tree no reviewer has
  // read. An unanswered security question is not an approval.
  //
  // ASR-06 refined the REASON without touching that invariant. With no verdict
  // resolved for the head, the honest reason is `missing`, not `queued`: ASR-04
  // only writes this row when a job for that head is in the queue, so a routed
  // row with no job means the head has since advanced. Reporting "queued" there
  // would claim work is in flight for a tree nothing is reviewing.
  const decision = pickAdversarialGateStatus({
    reviewRow: { review_status: 'argus-security-queued', reviewer: 'argus-security' },
  });

  assert.equal(decision.state, 'pending');
  assert.equal(decision.reason, 'argus-security-review-missing');
});

test('pickAdversarialGateStatus reports CI-blocked rereviews as pending', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      review_status: REREVIEW_CI_BLOCKED_STATUS,
      failure_message: '[ci-regression-no-job] public-clone-readiness=FAILURE',
    }),
  });

  assert.equal(decision.state, 'pending');
  assert.equal(decision.reason, 'rereview-ci-blocked');
});

test('pickAdversarialGateStatus reports a genuinely queued Argus job as queued', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: { review_status: 'argus-security-queued', reviewer: 'argus-security' },
    argusVerdict: {
      state: 'queued',
      blocks: false,
      satisfiesGate: false,
      summary: 'Argus security review is queued for this head.',
    },
  });

  assert.equal(decision.state, 'pending');
  assert.equal(decision.reason, 'argus-security-review-queued');
});

test('pickAdversarialGateStatus does not hold a routable PR on an unanswered additive Argus job', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      reviewer_head_sha: 'abc123',
      reviewBody: '## Summary\nClean.\n## Verdict\nComment only',
    }),
    headSha: 'abc123',
    argusVerdict: {
      state: 'queued',
      blocks: false,
      satisfiesGate: false,
      summary: 'Argus security review is queued for this head.',
    },
  });

  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'review-settled');
});

test('pickAdversarialGateStatus still explains the legacy unroutable-bot status', () => {
  // ASR-04 stopped writing it, but rows on disk still carry it -- pre-backfill
  // strandings, reopened PRs, and rows written while the kill switch was off.
  // Deleting the branch would drop them through to the generic unknown-verdict
  // failure at the bottom, which says something false about why.
  const decision = pickAdversarialGateStatus({
    reviewRow: { review_status: 'unroutable-bot-author', reviewer: 'unroutable-bot-author' },
  });

  assert.equal(decision.state, 'failure');
  assert.equal(decision.reason, 'review-unroutable-bot-author');
});

test('pickAdversarialGateStatus fails closed for unparseable verdicts', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow(),
    latestJob: makeJob({
      reviewBody: [
        '## Summary',
        'The review body has no recognized verdict line.',
        '',
        '## Blocking issues',
        '- None.',
        '',
        '## Verdict',
        'Needs work',
      ].join('\n'),
    }),
  });

  assert.equal(decision.state, 'failure');
  assert.equal(decision.reason, 'unknown-verdict');
});

test('pickAdversarialGateStatus holds a settled verdict pending when the live head moved past the reviewed head', () => {
  // Regression: a comment-only/approved verdict was reviewed at head A, then
  // the PR advanced to head B (remediation push / re-review still in flight).
  // The verdict no longer describes the merge tree, so the gate must not
  // greenlight head B until the re-review posts on it.
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({ reviewer_head_sha: 'aaaaaaa_reviewed_head' }),
    latestJob: makeJob(),
    headSha: 'bbbbbbb_live_head',
  });

  assert.equal(decision.state, 'pending');
  assert.equal(decision.reason, 'stale-review-head');
});

test('pickAdversarialGateStatus holds a settled posted row (no follow-up job) pending on a stale head', () => {
  // The !latestJob branch must respect the same staleness guard so a
  // comment-only verdict computed at head A cannot greenlight head B.
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      reviewer_head_sha: 'aaaaaaa_reviewed_head',
      reviewBody: '## Summary\nClean.\n## Verdict\nComment only',
    }),
    latestJob: null,
    headSha: 'bbbbbbb_live_head',
  });

  assert.equal(decision.state, 'pending');
  assert.equal(decision.reason, 'stale-review-head');
});

for (const failureCase of [
  {
    name: 'reviewer timeout',
    failure_message: '[reviewer-timeout] Command failed after reviewer timeout',
  },
  {
    name: 'launchctl bootstrap',
    failure_message: '[launchctl-bootstrap] Claude launchctl session bootstrap failed',
  },
  {
    name: 'cascade',
    failure_message: 'Reviewer hit a LiteLLM/upstream cascade failure; watcher backoff engaged.',
  },
  {
    name: 'unknown failure',
    failure_message: 'reviewer process exited without completion marker',
  },
]) {
  test(`pickAdversarialGateStatus holds stale failed ${failureCase.name} rows pending`, () => {
    const decision = pickAdversarialGateStatus({
      reviewRow: makeReviewRow({
        review_status: 'failed',
        reviewer_head_sha: 'aaaaaaa_reviewed_head',
        failure_message: failureCase.failure_message,
      }),
      latestJob: null,
      headSha: 'bbbbbbb_live_head',
    });

    assert.equal(decision.state, 'pending');
    assert.equal(decision.reason, 'stale-review-head');
  });
}

test('pickAdversarialGateStatus holds stale failed-orphan rows pending', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      review_status: 'failed-orphan',
      reviewer_head_sha: 'aaaaaaa_reviewed_head',
    }),
    latestJob: null,
    headSha: 'bbbbbbb_live_head',
  });

  assert.equal(decision.state, 'pending');
  assert.equal(decision.reason, 'stale-review-head');
});

test('pickAdversarialGateStatus settles when the reviewed head matches the live head', () => {
  // The guard must not block the normal path: once the re-review posts on the
  // current head, reviewer_head_sha catches up and the verdict applies.
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({ reviewer_head_sha: 'bbbbbbb_live_head' }),
    latestJob: makeJob(),
    headSha: 'bbbbbbb_live_head',
  });

  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'review-settled');
});

test('pickAdversarialGateStatus keeps current-head failed rows non-blocking', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      review_status: 'failed',
      reviewer_head_sha: 'bbbbbbb_live_head',
      failure_message: '[reviewer-timeout] Command failed after reviewer timeout',
    }),
    latestJob: null,
    headSha: 'bbbbbbb_live_head',
  });

  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'reviewer-timeout');
});

test('pickAdversarialGateStatus falls through the staleness guard on legacy rows without a reviewed head', () => {
  // Rows predating the reviewer_head_sha column carry no reviewed head; the
  // guard must not block them (it would block every legacy PR forever).
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow(),
    latestJob: makeJob(),
    headSha: 'bbbbbbb_live_head',
  });

  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'review-settled');
});

test('pickAdversarialGateStatus keeps posted rows without a follow-up ledger entry pending', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow(),
    latestJob: null,
  });

  assert.equal(decision.state, 'pending');
  assert.equal(decision.reason, 'awaiting-ledger');
});

test('a newer clean pending job cannot release the gate over same-PR active remediation', async () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-gate-'));
  const base = path.join(rootDir, 'data', 'follow-up-jobs');
  mkdirSync(path.join(base, 'in-progress'), { recursive: true });
  mkdirSync(path.join(base, 'pending'), { recursive: true });
  const prefix = followUpJobFilePrefix(makeJob().repo, makeJob().prNumber);
  writeFileSync(path.join(base, 'in-progress', `${prefix}active.json`), JSON.stringify(makeJob({
    status: 'in_progress',
    lastHeartbeatAt: new Date().toISOString(),
    claimedAt: '2026-04-21T08:00:00.000Z',
  })));
  writeFileSync(path.join(base, 'pending', `${prefix}new-clean.json`), JSON.stringify(makeJob({
    status: 'pending',
    createdAt: '2026-04-21T09:00:00.000Z',
    reviewBody: '## Summary\nClean.\n## Blocking issues\n- None.\n## Non-blocking issues\n- None.\n## Verdict\nComment only',
  })));
  const snapshot = await buildAdversarialGateSnapshot(rootDir, {
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 53,
    headSha: 'abc123',
    reviewRow: makeReviewRow({ reviewer_head_sha: 'abc123' }),
  });
  assert.equal(snapshot.latestJob.status, 'pending');
  assert.equal(snapshot.hasActiveSamePrRemediation, true);
  const decision = pickAdversarialGateStatus(snapshot);
  assert.equal(decision.state, 'pending');
  assert.equal(decision.reason, 'remediation-in-progress');
});

test('pickAdversarialGateStatus treats reconciled posted rows with queued follow-up as armed', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow(),
    latestJob: makeJob({
      status: 'pending',
      reviewBody: '## Summary\nStill blocked.\n## Verdict\nRequest changes',
    }),
  });

  assert.equal(decision.state, 'pending');
  assert.equal(decision.reason, 'remediation-queued');
});

test('pickAdversarialGateStatus settles comment-only posted rows even without a follow-up job', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      reviewBody: '## Summary\nClean.\n## Verdict\nComment only',
    }),
    latestJob: null,
  });

  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'review-settled');
});

test('Grok comment-only posted row settles the review gate', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      reviewer: 'grok',
      reviewer_login: 'lacey-grok-reviewer[bot]',
      reviewBody: '## Summary\nClean.\n## Verdict\nComment only',
    }),
    latestJob: null,
  });
  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'review-settled');
});

test('pickAdversarialGateStatus keeps pending clean verdict-carrier jobs queued', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow(),
    latestJob: makeJob({ status: 'pending' }),
  });

  assert.equal(decision.state, 'pending');
  assert.equal(decision.reason, 'remediation-queued');
});

test('pickAdversarialGateStatus settles a pending job identified by the shared no-remediation predicate', () => {
  const latestJob = makeJob({
    status: 'pending',
    reviewBody: '## Summary\nClean.\n\n## Blocking Issues\n- None.\n\n## Non-blocking Issues\n- None.\n\n## Verdict\nComment only',
  });

  assert.equal(isSettledReviewJob(latestJob), true);
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow(),
    latestJob,
  });

  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'review-settled');
});

test('pickAdversarialGateStatus returns pending while remediation is active', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow(),
    latestJob: makeJob({
      status: 'in_progress',
      reviewBody: '## Summary\nStill blocked.\n## Verdict\nRequest changes',
    }),
  });

  assert.equal(decision.state, 'pending');
  assert.equal(decision.reason, 'remediation-in-progress');
});

test('pickAdversarialGateStatus keeps operator-retriggered clean jobs pending while active', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow(),
    latestJob: makeJob({
      status: 'in_progress',
      reviewBody: '## Summary\nOperator requested another pass.\n## Verdict\nComment only',
      remediationPlan: {
        currentRound: 2,
        maxRounds: 3,
        nextAction: {
          type: 'reconcile-worker',
          round: 2,
          operatorVisibility: 'explicit',
        },
      },
    }),
  });

  assert.equal(decision.state, 'pending');
  assert.equal(decision.reason, 'remediation-in-progress');
});

test('pickAdversarialGateStatus posts non-blocking success when remediation stopped (operator decides)', () => {
  // Pipeline-give-up cases intentionally do not block the GitHub merge
  // button; the operator reads the review thread and decides. Real
  // adversarial findings still fire `failure` via the `blocking-review`
  // path (covered by a separate test).
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow(),
    latestJob: makeJob({
      status: 'stopped',
      reviewBody: '## Summary\nStill blocked.\n## Verdict\nRequest changes',
    }),
  });

  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'remediation-stopped');
  assert.match(decision.description, /operator decision required/i);

  // `success` here means "the merge button is not blocked", NOT "review converged".
  // A reader who sees only the state merges over standing findings -- that is how
  // agent-os#5040 shipped, and #5062 nearly repeated it. The description must say
  // findings are unresolved, name the verdict, and set the machine-readable flag.
  assert.equal(decision.operatorDecisionRequired, true);
  assert.match(decision.description, /findings unresolved/i);
  assert.match(decision.description, /NOT a clean review/i);
  assert.match(decision.description, /Request-changes/i);
});

test('max-rounds stop reports an operator decision when hammer eligibility is unknown', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow(),
    latestJob: makeJob({
      status: 'stopped',
      reviewBody: '## Verdict\nRequest changes',
      remediationPlan: { stop: { code: 'max-rounds-reached' } },
    }),
  });
  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'remediation-stopped');
  assert.match(decision.description, /operator decision required/i);
  assert.equal(decision.operatorDecisionRequired, true);
});

test('pickAdversarialGateStatus flags remediation-failed as an operator decision too', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow(),
    latestJob: makeJob({
      status: 'failed',
      reviewBody: '## Summary\nStill blocked.\n## Verdict\nRequest changes',
    }),
  });

  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'remediation-failed');
  assert.equal(decision.operatorDecisionRequired, true);
  assert.match(decision.description, /NOT a clean review/i);
});

test('a genuinely settled review is NOT flagged as needing an operator decision', () => {
  // The other half of the contract: the flag must separate give-up from convergence,
  // so it has to be absent when the review really did settle clean.
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow(),
    latestJob: makeJob({
      status: 'completed',
      reviewBody: '## Summary\nAll good.\n## Verdict\nComment only',
    }),
  });

  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'review-settled');
  assert.equal(decision.operatorDecisionRequired, false);
});

test('pickAdversarialGateStatus settles clean re-review jobs after remediation is suppressed', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-gate-'));
  createFollowUpJob({ branch: 'fixture/remediation',
    rootDir,
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 53,
    reviewerModel: 'claude',
    linearTicketId: null,
    reviewPostedAt: '2026-05-07T18:30:00.000Z',
    critical: false,
    priorCompletedRounds: 2,
    maxRemediationRounds: 2,
    reviewBody: [
      '## Summary',
      'Clean final review.',
      '',
      '## Blocking issues',
      '- None.',
      '',
      '## Non-blocking issues',
      '- None.',
      '',
      '## Verdict',
      'Comment only',
    ].join('\n'),
  });

  const cleanJob = claimNextFollowUpJob({
    rootDir,
    claimedAt: '2026-05-07T18:31:00.000Z',
    returnStopped: true,
  });

  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow(),
    latestJob: cleanJob.job,
  });

  assert.equal(cleanJob.stopped, true);
  assert.equal(cleanJob.reason, 'no-remediation-required');
  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'review-settled');
});

test('pickAdversarialGateStatus keeps PR #53 queued-rereview shape pending until the second review posts', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({ review_status: 'pending' }),
    latestJob: makeJob({
      status: 'completed',
      reviewBody: '## Summary\nRemediation done.\n## Verdict\nRequest changes',
      reReview: {
        requested: true,
      },
    }),
  });

  assert.equal(decision.state, 'pending');
  assert.equal(decision.reason, 'rereview-queued');
  assert.match(decision.description, /queued re-review/i);
});

test('pickAdversarialGateStatus lets a clean settled verdict satisfy a queued head-change rereview', () => {
  const decision = pickAdversarialGateStatus({
    headSha: 'rebased-head',
    reviewRow: makeReviewRow({
      review_status: 'pending',
      rereview_reason: 'auto-refresh: posted review on stale head old-head; current head is rebased-head',
    }),
    latestJob: makeJob({
      revisionRef: 'rebased-head',
      reviewBody: [
        '## Summary',
        'Clean final review.',
        '',
        '## Blocking issues',
        '- None.',
        '',
        '## Verdict',
        'Comment only',
      ].join('\n'),
      reReview: {
        requested: true,
      },
    }),
  });

  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'review-settled-head-change-rereview');
});

test('pickAdversarialGateStatus accepts camelCase queued head-change rereview rows', () => {
  const decision = pickAdversarialGateStatus({
    headSha: 'rebased-head',
    reviewRow: makeReviewRow({
      review_status: undefined,
      reviewStatus: 'pending',
      rereviewReason: 'auto-refresh: posted review on stale head old-head; current head is rebased-head',
    }),
    latestJob: makeJob({
      revisionRef: 'rebased-head',
      reviewBody: [
        '## Summary',
        'Clean final review.',
        '',
        '## Blocking issues',
        '- None.',
        '',
        '## Verdict',
        'Comment only',
      ].join('\n'),
      reReview: {
        requested: true,
      },
    }),
  });

  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'review-settled-head-change-rereview');
});

test('pickAdversarialGateStatus fails closed when queued head-change job has no proven head', () => {
  const decision = pickAdversarialGateStatus({
    headSha: 'rebased-head',
    reviewRow: makeReviewRow({
      review_status: 'pending',
      rereview_reason: 'auto-refresh: posted review on stale head old-head; current head is rebased-head',
    }),
    latestJob: makeJob({
      revisionRef: null,
      currentRevisionRef: null,
      subjectRef: { revisionRef: null },
      reviewBody: [
        '## Summary',
        'Clean final review.',
        '',
        '## Blocking issues',
        '- None.',
        '',
        '## Verdict',
        'Comment only',
      ].join('\n'),
      reReview: {
        requested: true,
      },
    }),
  });

  assert.equal(decision.state, 'pending');
  assert.equal(decision.reason, 'rereview-queued');
});

test('pickAdversarialGateStatus still blocks a queued findings rereview with a clean-looking body', () => {
  const decision = pickAdversarialGateStatus({
    headSha: 'remediated-head',
    reviewRow: makeReviewRow({
      review_status: 'pending',
      rereview_reason: 'Remediation applied and ready for another adversarial review pass.',
    }),
    latestJob: makeJob({
      revisionRef: 'remediated-head',
      reviewBody: [
        '## Summary',
        'Looks clean, but this rereview was requested to validate fixed findings.',
        '',
        '## Blocking issues',
        '- None.',
        '',
        '## Verdict',
        'Comment only',
      ].join('\n'),
      reReview: {
        requested: true,
      },
    }),
  });

  assert.equal(decision.state, 'pending');
  assert.equal(decision.reason, 'rereview-queued');
});

test('pickAdversarialGateStatus keeps fast-merge skipped rows pending', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      pr_state: 'fast_merge_skipped',
      review_status: 'fast_merge_skipped',
    }),
    latestJob: null,
  });

  assert.equal(decision.state, 'pending');
  assert.equal(decision.reason, 'fast-merge-skipped');
});

test('pickAdversarialGateStatus reports reviewer timeout precisely (non-blocking, operator decides)', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      review_status: 'failed',
      failure_message: '[reviewer-timeout] Command failed after reviewer timeout',
    }),
    latestJob: null,
  });

  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'reviewer-timeout');
  assert.match(decision.description, /timed out/i);
  assert.match(decision.description, /operator decides/i);
});

test('pickAdversarialGateStatus reports launchctl bootstrap precisely (non-blocking, operator decides)', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      review_status: 'failed',
      failure_message: '[launchctl-bootstrap] Claude launchctl session bootstrap failed',
    }),
    latestJob: null,
  });

  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'reviewer-launchctl-bootstrap');
  assert.match(decision.description, /bootstrap failed/i);
  assert.match(decision.description, /operator decides/i);
});

test('pickAdversarialGateStatus only trusts bracket tags at the message prefix', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      review_status: 'failed',
      failure_message: '[launchctl-bootstrap] stderr quoted stale row: [reviewer-timeout] Command timed out',
    }),
    latestJob: null,
  });

  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'reviewer-launchctl-bootstrap');
});

test('pickAdversarialGateStatus reports transient pending-upstream class precisely', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      review_status: 'pending-upstream',
      failure_message: '[reviewer-timeout] Command failed after reviewer timeout',
    }),
    latestJob: null,
  });

  assert.equal(decision.state, 'pending');
  assert.equal(decision.reason, 'reviewer-timeout-retry-pending');
  assert.match(decision.description, /retry is pending/i);
});

test('pickAdversarialGateStatus retro-classifies legacy raw cascade stderr', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      review_status: 'pending-upstream',
      failure_message: 'All upstream attempts failed in retry pool after command timed out after 600000ms',
    }),
    latestJob: null,
  });

  assert.equal(decision.state, 'pending');
  assert.equal(decision.reason, 'reviewer-cascade-retry-pending');
});

test('pickAdversarialGateStatus retro-classifies legacy raw progress-timeout stderr', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      review_status: 'pending-upstream',
      failure_message: 'Claude review failed: Command no output for 900000ms',
    }),
    latestJob: null,
  });

  assert.equal(decision.state, 'pending');
  assert.equal(decision.reason, 'reviewer-timeout-retry-pending');
});

test('pickAdversarialGateStatus recognizes legacy cascade failure messages', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      review_status: 'pending-upstream',
      failure_message: 'Reviewer hit a LiteLLM/upstream cascade failure; watcher backoff engaged.',
    }),
    latestJob: null,
  });

  assert.equal(decision.state, 'pending');
  assert.equal(decision.reason, 'reviewer-cascade-retry-pending');
});

test('pickAdversarialGateStatus does not infer timeout from debug-log fragments (non-blocking, operator decides)', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      review_status: 'failed',
      failure_message: 'debug: starting claude review\nreviewer process exited without completion marker',
    }),
    latestJob: null,
  });

  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'review-failed');
  assert.match(decision.description, /operator decides/i);
});

test('pickAdversarialGateStatus returns success for a scoped operator-approved override after rounds are exhausted', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow(),
    latestJob: makeJob({
      reviewBody: '## Summary\nRemaining issue accepted by operator.\n## Verdict\nRequest changes',
      remediationPlan: {
        currentRound: 2,
        maxRounds: 2,
      },
    }),
    operatorApproval: makeOperatorApproval(),
    headSha: 'abc123',
  });

  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'operator-approved');
});

test('pickAdversarialGateStatus lets scoped operator-approved override claimable remediation rounds', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow(),
    latestJob: makeJob({
      reviewBody: '## Summary\nStill blocking.\n## Verdict\nRequest changes',
      remediationPlan: {
        currentRound: 1,
        maxRounds: 2,
      },
    }),
    operatorApproval: makeOperatorApproval(),
    headSha: 'abc123',
  });

  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'operator-approved');
});

test('pickAdversarialGateStatus lets scoped operator-approved override pending review state', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({ review_status: 'reviewing' }),
    latestJob: makeJob({ status: 'in_progress' }),
    operatorApproval: makeOperatorApproval(),
    headSha: 'abc123',
  });

  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'operator-approved');
});

test('pickAdversarialGateStatus lets scoped operator-approved override missing review state', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: null,
    latestJob: null,
    operatorApproval: makeOperatorApproval(),
    headSha: 'abc123',
  });

  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'operator-approved');
});

test('pickAdversarialGateStatus lets explicit skip labels override operator-approved', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow(),
    latestJob: makeJob({
      reviewBody: '## Summary\nOperator accepted.\n## Verdict\nRequest changes',
    }),
    operatorApproval: makeOperatorApproval(),
    labels: [{ name: 'operator-approved' }, { name: 'do-not-merge' }],
  });

  assert.equal(decision.state, 'failure');
  assert.equal(decision.reason, 'operator-skip-label');
});

test('pickAdversarialGateStatus treats no-merge-hold as an explicit skip label', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow(),
    labels: [{ name: 'no-merge-hold' }, { name: 'operator-approved' }],
    operatorApproval: makeOperatorApproval(),
    headSha: 'abc123',
  });

  assert.equal(decision.state, 'failure');
  assert.equal(decision.reason, 'operator-skip-label');
});

test('pickAdversarialGateStatus does not red-light watcher-owned duplicate-family holds', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow(),
    labels: [{ name: 'duplicate-family-hold' }, { name: 'operator-approved' }],
    operatorApproval: makeOperatorApproval(),
    headSha: 'abc123',
  });

  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'operator-approved');
});

test('pickAdversarialGateStatus ignores unvalidated operator approvals', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow(),
    latestJob: makeJob({
      reviewBody: '## Summary\nStill blocked.\n## Verdict\nRequest changes',
    }),
    operatorApproval: {
      actor: 'fixture-operator',
    },
    headSha: 'abc123',
  });

  assert.equal(decision.state, 'failure');
  assert.equal(decision.reason, 'blocking-review');
});

test('publishAdversarialGateStatus skips duplicate decisions already recorded for the same head SHA', async () => {
  const rootDir = '/virtual/root';
  const ghCalls = [];
  const records = new Map();
  const writeOptions = [];
  const decision = {
    context: ADVERSARIAL_GATE_CONTEXT,
    state: 'pending',
    description: 'Queued re-review has not posted yet.',
    reason: 'rereview-queued',
  };

  const execFileImpl = async (command, args, options) => {
    ghCalls.push({ command, args, options });
    return { stdout: '{}', stderr: '' };
  };
  const writeRecordImpl = (filePath, content, options) => {
    writeOptions.push(options);
    const parsed = JSON.parse(content);
    records.set(JSON.stringify({
      repo: parsed.repo,
      prNumber: parsed.prNumber,
      headSha: parsed.headSha,
    }), parsed);
    return filePath;
  };
  const readRecordImpl = () => {
    const record = records.get(JSON.stringify({
      repo: 'laceyenterprises/adversarial-review',
      prNumber: 53,
      headSha: 'abc123',
    }));
    if (!record) {
      const err = new Error('ENOENT');
      err.code = 'ENOENT';
      throw err;
    }
    return `${JSON.stringify(record)}\n`;
  };

  const first = await publishAdversarialGateStatus(rootDir, {
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 53,
    headSha: 'abc123',
    decision,
    execFileImpl,
    env: {
      PATH: '/usr/bin:/bin',
      HOME: '/tmp/test-home',
      GITHUB_TOKEN: 'token-123',
      SHOULD_NOT_LEAK: 'nope',
    },
    writeRecordImpl,
    readRecordImpl,
    mkdirImpl: () => {},
  });

  const second = await publishAdversarialGateStatus(rootDir, {
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 53,
    headSha: 'abc123',
    decision,
    execFileImpl,
    env: {
      PATH: '/usr/bin:/bin',
      HOME: '/tmp/test-home',
      GITHUB_TOKEN: 'token-123',
      SHOULD_NOT_LEAK: 'nope',
    },
    writeRecordImpl,
    readRecordImpl,
    mkdirImpl: () => {},
  });

  assert.equal(first.posted, true);
  assert.equal(second.posted, false);
  assert.equal(second.reason, 'unchanged');
  assert.equal(ghCalls.length, 1);
  assert.deepEqual(writeOptions, [{ mode: 0o640 }]);
  assert.deepEqual(Object.keys(ghCalls[0].options.env).sort(), ['GH_TOKEN', 'HOME', 'PATH', 'GH_DEBUG', ...['GHO_RATE_LIMIT_SHARED_STATE_PATH', 'GHO_RATE_LIMIT_THROTTLE_FLOOR'].filter(key => process.env[key] !== undefined)].sort());

  const record = records.get(JSON.stringify({
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 53,
    headSha: 'abc123',
  }));
  assert.equal(record.state, 'pending');
  assert.equal(record.description, decision.description);
});

test('publishAdversarialGateStatus retains legacy docs withdrawal across status changes', async () => {
  const records = new Map();
  const identity = { repo: 'example/docs', prNumber: 7, headSha: 'withdrawn-head' };
  let record = { ...identity, state: 'pending', reason: 'docs-fast-path-not-eligible' };
  const publish = (headSha, reason) => publishAdversarialGateStatus('/virtual/root', {
    ...identity, headSha, decision: { state: 'pending', reason, description: reason },
    env: { GITHUB_TOKEN: 'fixture', PATH: '/usr/bin:/bin' },
    execFileImpl: async () => ({ stdout: '{}', stderr: '' }),
    mkdirImpl: () => {},
    readRecordImpl: () => JSON.stringify(record),
    writeRecordImpl: (file, content) => records.set(file, JSON.parse(content)),
  });
  const queued = await publish(identity.headSha, 'review-queued');
  assert.equal(queued.record.docsFastPathWithdrawn, true);
  record = queued.record;
  const running = await publish(identity.headSha, 'review-in-progress');
  assert.equal(running.record.docsFastPathWithdrawn, true);
  assert.equal(records.size, 1);
});

test('publishAdversarialGateStatus sends byte-equivalent required fields through adapter mutation', async () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'gate-status-adapter-'));
  const calls = [];
  const decision = {
    state: 'success',
    description: 'Adversarial review passed',
    reason: 'settled-success',
    context: ADVERSARIAL_GATE_CONTEXT,
  };

  const result = await publishAdversarialGateStatus(rootDir, {
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 54,
    headSha: 'def456',
    decision,
    execFileImpl: async (command, args, options = {}) => {
      calls.push({ command, args, options });
      assert.equal(command, '/fixture/github-adapter');
      return { stdout: JSON.stringify({ ok: true }) };
    },
    env: {
      PATH: '/usr/bin:/bin',
      HOME: '/tmp/test-home',
      GITHUB_TOKEN: 'status-token',
      GHA_ADAPTER_BIN: '/fixture/github-adapter',
      SHOULD_NOT_LEAK: 'nope',
    },
  });

  assert.equal(result.posted, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, [
    'write',
    '--kind',
    'commit-status',
    '--json',
    '--repo',
    'laceyenterprises/adversarial-review',
    '--head-sha',
    'def456',
    '--state',
    'success',
    '--context',
    ADVERSARIAL_GATE_CONTEXT,
    '--description',
    'Adversarial review passed',
  ]);
  assert.equal(calls[0].options.env.GH_TOKEN, 'status-token');
  assert.equal(calls[0].options.env.SHOULD_NOT_LEAK, undefined);
});

test('publishAdversarialGateStatus early-returns disabled-by-config when ADVERSARIAL_GATE_STATUS_DISABLED=true', async () => {
  const ghCalls = [];
  const writeCalls = [];
  const execFileImpl = async (command, args) => {
    ghCalls.push({ command, args });
    return { stdout: '', stderr: '' };
  };
  const writeRecordImpl = (filePath, content, options) => {
    writeCalls.push({ filePath, content, options });
    return filePath;
  };

  const result = await publishAdversarialGateStatus('/virtual/root', {
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 99,
    headSha: 'abc123',
    decision: {
      state: 'pending',
      description: 'Queued.',
      reason: 'review-queued',
    },
    execFileImpl,
    writeRecordImpl,
    env: {
      GITHUB_TOKEN: 'token-123',
      ADVERSARIAL_GATE_STATUS_DISABLED: 'true',
    },
  });

  assert.equal(result.posted, false);
  assert.equal(result.reason, 'disabled-by-config');
  assert.equal(result.record.repo, 'laceyenterprises/adversarial-review');
  assert.equal(result.record.headSha, 'abc123');
  assert.equal(ghCalls.length, 0, 'kill-switch must NOT POST to /statuses/');
  assert.equal(writeCalls.length, 0, 'kill-switch must NOT write a gate record');
});

test('publishAdversarialGateStatus rejects invalid PR numbers before path interpolation', async () => {
  await assert.rejects(
    publishAdversarialGateStatus('/virtual/root', {
      repo: 'laceyenterprises/adversarial-review',
      prNumber: 'not-a-number',
      headSha: 'abc123',
      decision: {
        state: 'pending',
        description: 'Queued.',
        reason: 'review-queued',
      },
      execFileImpl: async () => {
        throw new Error('should not post');
      },
      env: {
        GITHUB_TOKEN: 'token-123',
      },
    }),
    /Invalid PR number/
  );
});

test('pruneGateRecordsForPR removes stale gate records while keeping the current SHA', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-gate-prune-'));
  try {
    const recordDir = path.join(rootDir, 'data', 'adversarial-gate-status');
    mkdirSync(recordDir, { recursive: true });
    const stale = path.join(recordDir, 'laceyenterprises__adversarial-review-pr-53-oldsha.json');
    const current = path.join(recordDir, 'laceyenterprises__adversarial-review-pr-53-newsha.json');
    const other = path.join(recordDir, 'laceyenterprises__adversarial-review-pr-54-oldsha.json');
    writeFileSync(stale, '{}\n');
    writeFileSync(current, '{}\n');
    writeFileSync(other, '{}\n');

    const result = pruneGateRecordsForPR(rootDir, {
      repo: 'laceyenterprises/adversarial-review',
      prNumber: 53,
      keepHeadSha: 'newsha',
    });

    assert.deepEqual(result, { removed: 1 });
    assert.equal(existsSync(stale), false);
    assert.equal(existsSync(current), true);
    assert.equal(existsSync(other), true);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('posted watcher rows project the adversarial gate before merge-agent dispatch', async () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-gate-posted-'));
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 54;
    const headSha = 'abc123posted';
    const reviewRow = makeReviewRow({ pr_number: prNumber });
    const completedDir = path.join(rootDir, 'data', 'follow-up-jobs', 'completed');
    mkdirSync(completedDir, { recursive: true });
    writeFileSync(
      path.join(completedDir, `${followUpJobFilePrefix(repo, prNumber)}posted.json`),
      `${JSON.stringify({
        jobId: 'job-54',
        repo,
        prNumber,
        status: 'completed',
        createdAt: '2026-05-08T00:00:00.000Z',
        completedAt: '2026-05-08T00:01:00.000Z',
        reviewBody: '## Summary\nClean.\n## Verdict\nComment only',
        remediationPlan: {
          currentRound: 2,
          maxRounds: 2,
        },
        reReview: {
          requested: false,
        },
      }, null, 2)}\n`
    );

    const events = [];
    const ghCalls = [];
    const execFileImpl = async (command, args, options) => {
      events.push('status-post');
      ghCalls.push({ command, args, options });
      return { stdout: '{}', stderr: '' };
    };

    // This test exercises the merge-agent dispatch path, which only runs when
    // AMA is disabled. Pin it off so the host's live config.local.yaml (which
    // may enable AMA) cannot pre-empt merge-agent and drop 'merge-dispatch'.
    await withMergeAuthorityEnabled(false, () => handlePostedReviewRow({
      rootDir,
      repoPath: repo,
      prNumber,
      existing: reviewRow,
      currentReviewRowReader: () => reviewRow,
      projectGateStatusSafe: async (row) => {
        assert.equal(row, reviewRow);
        return projectAdversarialGateStatus(rootDir, {
          repo,
          prNumber,
          headSha,
          reviewRow: row,
          execFileImpl,
          env: {
            PATH: '/usr/bin:/bin',
            HOME: '/tmp/test-home',
            GITHUB_TOKEN: 'token-123',
          },
        });
      },
      fetchMergeAgentCandidateImpl: async () => {
        events.push('merge-fetch');
        return { repo, prNumber };
      },
      buildMergeAgentDispatchJobImpl: (_rootDir, candidate) => candidate,
      dispatchMergeAgentForPRImpl: async () => {
        events.push('merge-dispatch');
        return { decision: 'skip-test' };
      },
      resolveMergeAgentCoexistenceForWatcherImpl: async () => ({
        outcome: 'dispatch-merge-agent',
        dispatchEnv: null,
      }),
      logger: {
        log() {},
        error() {},
      },
    }));

    assert.deepEqual(events, ['status-post', 'merge-fetch', 'merge-dispatch']);
    assert.equal(ghCalls.length, 1);
    assert.equal(ghCalls[0].command, 'gh');
    assert.ok(ghCalls[0].args.includes(`repos/laceyenterprises/adversarial-review/statuses/${headSha}`));
    assert.ok(ghCalls[0].args.includes('state=success'));
    assert.ok(ghCalls[0].args.includes(`context=${ADVERSARIAL_GATE_CONTEXT}`));
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('posted watcher handler uses a fresher pending head-change rereview row when the settled verdict is clean', async () => {
  const repo = 'laceyenterprises/adversarial-review';
  const prNumber = 6667;
  const headSha = 'rebased-clean-head';
  const reviewRow = makeReviewRow({
    repo,
    pr_number: prNumber,
    review_status: 'pending',
    rereview_reason: 'auto-refresh: posted review on stale head old-head; current head is rebased-clean-head',
  });
  const dispatches = [];
  const fetches = [];
  const rootDir = mkdtempSync(path.join(tmpdir(), 'posted-review-pending-clean-'));
  try {
    const result = await withMergeAuthorityEnabled(false, () => handlePostedReviewRow({
      rootDir,
      repoPath: repo,
      prNumber,
      existing: makeReviewRow({ repo, pr_number: prNumber }),
      currentReviewRowReader: () => reviewRow,
      projectGateStatusSafe: async (row) => ({
        decision: pickAdversarialGateStatus({
          headSha,
          reviewRow: row,
          latestJob: makeJob({
            repo,
            prNumber,
            revisionRef: headSha,
            reviewBody: [
              '## Summary',
              'Clean final review.',
              '',
              '## Blocking issues',
              '- None.',
              '',
              '## Verdict',
              'Comment only',
            ].join('\n'),
            reReview: { requested: true },
          }),
        }),
      }),
      fetchMergeAgentCandidateImpl: async () => {
        fetches.push(prNumber);
        return { repo, prNumber, headSha };
      },
      buildMergeAgentDispatchJobImpl: (_rootDir, candidate) => candidate,
      dispatchMergeAgentForPRImpl: async (job) => {
        dispatches.push(job);
        return { decision: 'skip-test' };
      },
      resolveMergeAgentCoexistenceForWatcherImpl: async () => ({
        outcome: 'dispatch-merge-agent',
        dispatchEnv: null,
      }),
      logger: {
        log() {},
        error() {},
      },
    }));

    assert.equal(result.handled, true);
    assert.deepEqual(fetches, [prNumber]);
    assert.equal(dispatches.length, 1);
    assert.equal(result.gateDecision.reason, 'review-settled-head-change-rereview');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('posted watcher handler holds a fresher pending findings rereview row', async () => {
  const repo = 'laceyenterprises/adversarial-review';
  const prNumber = 6670;
  const reviewRow = makeReviewRow({
    repo,
    pr_number: prNumber,
    review_status: 'pending',
    rereview_reason: 'Remediation applied and ready for another adversarial review pass.',
  });
  const rootDir = mkdtempSync(path.join(tmpdir(), 'posted-review-pending-findings-'));
  try {
    const result = await handlePostedReviewRow({
      rootDir,
      repoPath: repo,
      prNumber,
      existing: makeReviewRow({ repo, pr_number: prNumber }),
      currentReviewRowReader: () => reviewRow,
      projectGateStatusSafe: async (row) => ({
        decision: pickAdversarialGateStatus({
          headSha: 'remediated-head',
          reviewRow: row,
          latestJob: makeJob({
            repo,
            prNumber,
            revisionRef: 'remediated-head',
            reReview: { requested: true },
          }),
        }),
      }),
      fetchMergeAgentCandidateImpl: async () => {
        throw new Error('must not fetch merge candidate while gate is pending');
      },
      logger: {
        log() {},
        error() {},
      },
    });

    assert.equal(result.handled, true);
    assert.equal(result.outcome, 'adversarial-gate-not-satisfied');
    assert.equal(result.gateDecision.state, 'pending');
    assert.equal(result.gateDecision.reason, 'rereview-queued');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('BUG-1: handlePostedReviewRow explicitly handles already-merged terminal PRs', async () => {
  const repo = 'laceyenterprises/adversarial-review';
  const prNumber = 639;
  const logs = [];
  const rootDir = mkdtempSync(path.join(tmpdir(), 'posted-review-terminal-'));
  try {
    const result = await handlePostedReviewRow({
      rootDir,
      repoPath: repo,
      prNumber,
      existing: makeReviewRow({ repo, pr_number: prNumber }),
      currentReviewRowReader: () => makeReviewRow({ repo, pr_number: prNumber }),
      projectGateStatusSafe: async () => {},
      latestFollowUpJobFinder: () => null,
      latestPostedReviewBodyFinder: () => null,
      reviewBodyHasScopeViolationFindingImpl: () => false,
      fetchMergeAgentCandidateImpl: async () => ({
        repo,
        prNumber,
        headSha: 'abc123',
        prState: 'merged',
        merged: true,
      }),
      buildMergeAgentDispatchJobImpl: (_rootDir, candidate) => ({
        repo: candidate.repo,
        prNumber: candidate.prNumber,
        headSha: candidate.headSha,
      }),
      resolveMergeAgentCoexistenceForWatcherImpl: async () => ({
        outcome: 'pr-terminal',
        terminalReason: 'merged',
      }),
      logger: {
        log(message) { logs.push(message); },
        error() {},
      },
    });

    assert.equal(result.handled, true);
    assert.equal(result.prTerminal, true);
    assert.equal(result.dispatchJob.prNumber, prNumber);
    assert.match(logs.join('\n'), /already merged/);
    assert.doesNotMatch(logs.join('\n'), /closed/);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('projectAdversarialGateStatus posts the env-override context when ADV_GATE_STATUS_CONTEXT is set', async () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-gate-override-'));
  try {
    const repo = 'galileo/example';
    const prNumber = 77;
    const headSha = 'overrideheadsha';
    const reviewRow = makeReviewRow({
      repo,
      pr_number: prNumber,
      review_body: '## Summary\nClean.\n## Verdict\nComment only',
    });

    const ghCalls = [];
    const execFileImpl = async (command, args, options) => {
      ghCalls.push({ command, args, options });
      return { stdout: '{}', stderr: '' };
    };

    const result = await projectAdversarialGateStatus(rootDir, {
      repo,
      prNumber,
      headSha,
      reviewRow,
      execFileImpl,
      env: {
        PATH: '/usr/bin:/bin',
        HOME: '/tmp/test-home',
        GITHUB_TOKEN: 'token-123',
        ADV_GATE_STATUS_CONTEXT: 'galileo/adversarial-gate',
      },
    });

    assert.equal(ghCalls.length, 1);
    assert.ok(ghCalls[0].args.includes('context=galileo/adversarial-gate'));
    assert.ok(!ghCalls[0].args.some((arg) => arg === `context=${DEFAULT_ADVERSARIAL_GATE_CONTEXT}`));
    assert.equal(result.decision.context, 'galileo/adversarial-gate');
    assert.equal(result.publish.posted, true);
    assert.equal(result.publish.record.context, 'galileo/adversarial-gate');
    assert.equal(result.snapshot.settledReview, null);
    assert.equal(result.snapshot.reviewedHeadSha, null);
    assert.equal(result.snapshot.mergeableState, '');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('projectAdversarialGateStatus passes durable decision fields and domainId to generic providers', async () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-gate-generic-'));
  try {
    const observed = [];
    const repo = 'galileo/example';
    const prNumber = 88;
    const headSha = 'genericheadsha';
    const reviewRow = makeReviewRow({
      repo,
      pr_number: prNumber,
      reviewer_head_sha: headSha,
      review_body: '## Summary\nClean.\n## Verdict\nComment only',
    });

    const result = await projectAdversarialGateStatus(rootDir, {
      repo,
      prNumber,
      headSha,
      domainId: 'research-finding',
      reviewRow,
      now: () => new Date('2026-07-27T15:00:00.000Z'),
      gateProvider: {
        providerId: 'fixture-gate',
        async gate(subject, revisionRef, decision) {
          observed.push({ subject, revisionRef, decision });
          return { gated: true, providerId: 'fixture-gate', revisionRef };
        },
      },
      env: {
        PATH: '/usr/bin:/bin',
        HOME: '/tmp/test-home',
        GITHUB_TOKEN: 'token-123',
      },
    });

    assert.equal(observed.length, 1);
    assert.deepEqual(observed[0].subject, {
      domainId: 'research-finding',
      repo,
      prNumber,
    });
    assert.equal(observed[0].revisionRef, headSha);
    assert.equal(observed[0].decision.observedAt, '2026-07-27T15:00:00.000Z');
    assert.equal(observed[0].decision.sourceRef, `adversarial-gate:${repo}#${prNumber}:${headSha}`);
    assert.equal(observed[0].decision.context, DEFAULT_ADVERSARIAL_GATE_CONTEXT);
    assert.equal(result.decision.observedAt, '2026-07-27T15:00:00.000Z');
    assert.equal(result.publish.providerId, 'fixture-gate');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('maybeDispatchAmaClosureFor passes the canonical blocker and CI snapshot into AMA eligibility', async () => {
  let observed = null;
  const result = await maybeDispatchAmaClosureFor({
    reviewStateRow: makeReviewRow({
      last_verdict: 'Comment only',
      risk_class: 'low',
      remediation_pending: 0,
      reviewer: 'claude',
      reviewer_login: 'reviewer-06',
      // The closer resolves blocking/non-blocking findings from the SAME authoritative
      // current-head body it resolves the verdict from
      // (`resolveSettledReviewVerdict`), NOT from an injected
      // `dispatchJob.blockingFindingState`. A settled `Comment only` body whose
      // finding sections are `- None.` is `known: 0`.
      reviewer_head_sha: 'abc123',
      review_body: '## Summary\nLooks fine.\n\n## Verdict\nComment only\n\n## Blocking Issues\n\n- None.\n\n## Non-blocking Issues\n\n- None.',
    }),
    // dispatchJob blocker fields are intentionally stale here: they are no
    // longer the source of truth for the closer's blocking-findings axis.
    dispatchJob: {
      blockingFindingCount: 5,
      blockingFindingState: 'unknown',
    },
    candidate: {
      headSha: 'abc123',
      riskClass: 'low',
      prAuthor: 'codex-worker-bot',
      prState: 'open',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' }],
      branchProtection: { requiredContexts: ['agent-os/adversarial-gate', 'ci/test'] },
      isDraft: false,
    },
    labelNames: ['adversarial-merge-requested'],
    operatorApprovalEvent: null,
    adversarialMergeRequestedEvent: {
      actor: 'operator-06',
      createdAt: '2026-06-11T23:20:00.000Z',
      nodeId: 'LE_adversarial_merge_requested',
      headSha: 'abc123',
    },
    repoPath: 'subject-06',
    prNumber: 265,
    currentRevisionRef: 'abc123',
    logger: { warn() {} },
    // Live-review reconcile fires because the stored body is settled-success;
    // return the same settled comment-only body on the head so the authoritative
    // path resolves `known: 0`.
    fetchLatestHeadReviewBodiesImpl: async () => [
      '## Summary\nLooks fine.\n\n## Verdict\nComment only\n\n## Blocking Issues\n\n- None.\n\n## Non-blocking Issues\n\n- None.',
    ],
    loadConfigImpl: () => ({
      getMergeAuthorityConfig() {
        return { enabled: true };
      },
    }),
    runDaemonCleanMergeAttemptImpl: async () => ({ disposition: 'failed-closed',
      reason: 'merge-retry-budget-exhausted', attempts: 2 }),
    maybeDispatchAmaCloserImpl: async (payload) => {
      observed = payload;
      return {
        dispatched: false,
        reason: 'not-eligible',
        reasons: ['blocking-findings-present', 'ci-not-green'],
      };
    },
  });

  assert.equal(result.dispatched, false);
  assert.equal(result.namedReason, 'not-eligible:blocking-findings-present');
  assert.equal(observed.reviewState.blockingFindingCount, 0);
  assert.equal(observed.reviewState.blockingFindingState, 'known');
  assert.equal(observed.reviewState.nonBlockingFindingCount, 0);
  assert.equal(observed.reviewState.nonBlockingFindingState, 'known');
  // A mergeable PR (mergeable=MERGEABLE, mergeStateStatus=CLEAN) must resolve to
  // 'MERGEABLE' so the eligibility gate (which compares against 'MERGEABLE')
  // passes. The prior mapping yielded 'CLEAN' here, which !== 'MERGEABLE' and
  // made AMA report `pr-not-mergeable` for every clean PR.
  assert.equal(observed.prMetadata.mergeableState, 'MERGEABLE');
  assert.deepEqual(observed.prMetadata.statusCheckRollup, [
    { __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' },
  ]);
  assert.deepEqual(observed.prMetadata.branchProtection.requiredContexts, [
    'agent-os/adversarial-gate',
    'ci/test',
  ]);
  assert.deepEqual(observed.options.adversarialMergeRequested, {
    applied: true,
    observedRevisionRef: 'abc123',
    actor: 'operator-06',
    eventId: 'LE_adversarial_merge_requested',
    observedAt: '2026-06-11T23:20:00.000Z',
  });
});

test('maybeDispatchAmaClosureFor preserves explicit conflicting mergeability over CLEAN status', async () => {
  let observed = null;
  const result = await maybeDispatchAmaClosureFor({
    reviewStateRow: makeReviewRow({
      last_verdict: 'Comment only',
      risk_class: 'low',
      remediation_pending: 0,
      reviewer_login: 'claude-reviewer-lacey',
    }),
    dispatchJob: {
      blockingFindingCount: 0,
      blockingFindingState: 'known',
    },
    candidate: {
      headSha: 'abc123',
      riskClass: 'low',
      prAuthor: 'codex-worker-bot',
      prState: 'open',
      mergeable: 'CONFLICTING',
      mergeStateStatus: 'CLEAN',
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' }],
      branchProtection: { requiredContexts: ['agent-os/adversarial-gate'] },
      isDraft: false,
    },
    labelNames: ['adversarial-merge-requested'],
    operatorApprovalEvent: null,
    adversarialMergeRequestedEvent: null,
    repoPath: 'laceyenterprises/adversarial-review',
    prNumber: 265,
    currentRevisionRef: 'abc123',
    logger: { warn() {} },
    loadConfigImpl: () => ({
      getMergeAuthorityConfig() {
        return { enabled: true };
      },
    }),
    maybeDispatchAmaCloserImpl: async (payload) => {
      observed = payload;
      return { dispatched: false, reason: 'fixture' };
    },
  });

  assert.equal(result.dispatched, false);
  assert.equal(observed.prMetadata.mergeableState, 'CONFLICTING');
});

test('RVHAND-06: maybeDispatchAmaClosureFor does not re-sample classified non-mergeable states', async () => {
  let mergeAttempt = null;
  const result = await maybeDispatchAmaClosureFor({
    reviewStateRow: makeReviewRow({
      last_verdict: 'Comment only',
      risk_class: 'low',
      remediation_pending: 0,
      reviewer: 'claude',
      reviewer_head_sha: 'abc123',
      review_body: '## Verdict\nComment only\n\n## Blocking Issues\n\n- None.\n\n## Non-blocking Issues\n\n- None.',
    }),
    dispatchJob: {
      blockingFindingCount: 0,
      blockingFindingState: 'known',
    },
    candidate: {
      headSha: 'abc123',
      riskClass: 'low',
      prAuthor: 'codex-worker-bot',
      prState: 'open',
      mergeable: 'BLOCKED',
      mergeStateStatus: 'BEHIND',
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' }],
      branchProtection: { requiredContexts: ['agent-os/adversarial-gate'] },
      isDraft: false,
    },
    labelNames: ['adversarial-merge-requested'],
    operatorApprovalEvent: null,
    adversarialMergeRequestedEvent: null,
    repoPath: 'laceyenterprises/adversarial-review',
    prNumber: 265,
    currentRevisionRef: 'abc123',
    logger: { warn() {}, log() {} },
    fetchLatestHeadReviewBodiesImpl: async () => [
      '## Verdict\nComment only\n\n## Blocking Issues\n\n- None.\n\n## Non-blocking Issues\n\n- None.',
    ],
    loadConfigImpl: () => ({
      getMergeAuthorityConfig() {
        return { enabled: true };
      },
    }),
    maybeDispatchAmaCloserImpl: async () => ({ dispatched: false, reason: 'not-eligible' }),
    runDaemonCleanMergeAttemptImpl: async (payload) => {
      mergeAttempt = payload;
      return { disposition: 'not-taken', reason: 'not-eligible' };
    },
  });

  assert.equal(result.dispatched, false);
  assert.equal(mergeAttempt.mergeabilityForGate.mergeable, 'BLOCKED');
  assert.equal(mergeAttempt.mergeabilityForGate.mergeStateStatus, 'BEHIND');
});

test('maybeDispatchAmaClosureFor resolves risk class from the remediation ledger when neither candidate nor review row carries it', async (t) => {
  // Root cause of "AMA closed 0 PRs ever": fetchMergeAgentCandidate never sets
  // candidate.riskClass and reviewed_prs has no risk_class column, so the
  // eligibility riskClass fell back to 'unknown' (always two-key) for EVERY PR.
  // It must instead use the remediation ledger's latestRiskClass
  // (DEFAULT_RISK_CLASS = 'medium' for a PR with no jobs) — the same class the
  // round-budget path already computes.
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-gate-domain-'));
  mkdirSync(path.join(rootDir, 'domains'));
  copyFileSync(new URL('../domains/code-pr.json', import.meta.url), path.join(rootDir, 'domains', 'code-pr.json'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  let observed = null;
  await maybeDispatchAmaClosureFor({
    rootDir,
    reviewStateRow: makeReviewRow({
      last_verdict: 'Comment only',
      // risk_class explicitly NULL — production reviewed_prs has no such column.
      risk_class: null,
      remediation_pending: 0,
      reviewer_login: 'claude-reviewer-lacey',
    }),
    dispatchJob: {
      blockingFindingCount: 0,
      blockingFindingState: 'known',
    },
    candidate: {
      headSha: 'abc123',
      // riskClass intentionally omitted — fetchMergeAgentCandidate never sets it.
      prAuthor: 'codex-worker-bot',
      prState: 'open',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' }],
      branchProtection: { requiredContexts: [] },
      isDraft: false,
    },
    labelNames: [],
    operatorApprovalEvent: null,
    adversarialMergeRequestedEvent: null,
    // Fixture repo/PR with no remediation jobs -> latestRiskClass defaults to
    // DEFAULT_RISK_CLASS ('medium').
    repoPath: 'laceyenterprises/nonexistent-ama-riskclass-fixture',
    prNumber: 999999,
    currentRevisionRef: 'abc123',
    logger: { warn() {} },
    loadConfigImpl: () => ({
      getMergeAuthorityConfig() {
        // Operator all-classes config: medium is allowlisted and branch
        // protection is waived, so the ONLY thing that could refuse this
        // settled-success PR is the risk-class resolution.
        return {
          enabled: true,
          eligibility: {
            riskClasses: ['low', 'medium', 'high', 'critical'],
            highRiskRequiresTwoKey: false,
          },
          branchProtection: { required: false },
        };
      },
    }),
    requestEligibleHammerWakeImpl: ({ shared }) => { observed = observedFromShared(shared,
      resolveMergeAuthorityConfigFromDomain(loadDomainConfig(rootDir, 'code-pr'), {
        enabled: true, eligibility: { riskClasses: ['low', 'medium', 'high', 'critical'], highRiskRequiresTwoKey: false },
        branchProtection: { required: false } })); },
    maybeDispatchAmaCloserImpl: async (payload) => {
      observed = payload;
      return { dispatched: false, reason: 'fixture' };
    },
  });

  assert.ok(observed, 'normalized ownership evidence should be built');
  // (1) Resolution: the ledger default ('medium'), not 'unknown'.
  assert.equal(observed.reviewState.riskClass, 'medium');
  assert.notEqual(observed.reviewState.riskClass, 'unknown');

  // (2) Full eligibility result: feeding the resolved reviewState through the
  // real predicate proves the class is no longer `unknown`. The domain policy
  // is authoritative over the fallback config, so `medium` can still be refused
  // by the code-pr allowlist without regressing the risk-class resolution.
  const eligibility = isEligibleForAmaClosure(
    observed.reviewState,
    observed.prMetadata,
    observed.cfg,
    observed.options,
  );
  assert.equal(eligibility.trace.riskClass.resolved, 'medium');
  assert.equal(eligibility.trace.riskClass.requiresTwoKey, false);
  assert.ok(
    eligibility.reasons.includes('risk-class-not-permitted'),
    'medium should remain subject to the domain risk allowlist',
  );
});

test('maybeDispatchAmaClosureFor carries stale reviewed head into AMA instead of current PR head', async () => {
  let observed = null;
  await maybeDispatchAmaClosureFor({
    reviewStateRow: makeReviewRow({
      review_body: '## Summary\nClean on the old head.\n## Verdict\nComment only',
      reviewer_head_sha: 'head-a-reviewed',
      reviewer_login: 'claude-reviewer-lacey',
    }),
    dispatchJob: {
      blockingFindingCount: 0,
      blockingFindingState: 'known',
    },
    candidate: {
      headSha: 'head-b-current',
      riskClass: 'low',
      prAuthor: 'codex-worker-bot',
      prState: 'open',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      statusCheckRollup: [],
      branchProtection: { requiredContexts: [] },
      isDraft: false,
    },
    labelNames: [],
    operatorApprovalEvent: null,
    adversarialMergeRequestedEvent: null,
    repoPath: 'laceyenterprises/nonexistent-ama-stale-review-head-fixture',
    prNumber: 999998,
    currentRevisionRef: 'head-b-current',
    logger: { warn() {} },
    loadConfigImpl: () => ({
      getMergeAuthorityConfig() {
        return {
          enabled: true,
          eligibility: {
            riskClasses: ['low', 'medium', 'high', 'critical'],
            highRiskRequiresTwoKey: false,
          },
          branchProtection: { required: false },
        };
      },
    }),
    requestEligibleHammerWakeImpl: ({ shared }) => { observed = observedFromShared(shared); },
    maybeDispatchAmaCloserImpl: async (payload) => {
      observed = payload;
      return { dispatched: false, reason: 'fixture' };
    },
  });

  assert.ok(observed, 'normalized ownership evidence should be built');
  assert.equal(observed.reviewState.verdict, '');
  assert.equal(observed.reviewState.headSha, 'head-a-reviewed');
  assert.equal(observed.prMetadata.headSha, 'head-b-current');

  const eligibility = isEligibleForAmaClosure(
    observed.reviewState,
    observed.prMetadata,
    observed.cfg,
    observed.options,
  );
  assert.ok(eligibility.reasons.includes('stale-review-head'));
  assert.ok(eligibility.reasons.includes('verdict-not-settled-success'));
});

async function observeAmaSnapshotProjection({
  rootDir,
  reviewRow,
  candidate,
  repoPath = 'laceyenterprises/adversarial-review',
  prNumber = 265,
  labelNames = [],
  fetchLatestHeadReviewBodiesImpl = async () => [reviewRow.review_body || reviewRow.reviewBody || ''],
} = {}) {
  let observed = null;
  await maybeDispatchAmaClosureFor({
    rootDir,
    reviewStateRow: reviewRow,
    dispatchJob: {
      blockingFindingCount: 99,
      blockingFindingState: 'unknown',
    },
    candidate,
    labelNames,
    operatorApprovalEvent: null,
    adversarialMergeRequestedEvent: null,
    repoPath,
    prNumber,
    currentRevisionRef: candidate?.headSha || null,
    logger: { warn() {} },
    fetchLatestHeadReviewBodiesImpl,
    loadConfigImpl: () => ({
      getMergeAuthorityConfig() {
        return {
          enabled: true,
          eligibility: {
            riskClasses: ['low', 'medium', 'high', 'critical'],
            highRiskRequiresTwoKey: false,
          },
          branchProtection: { required: false },
        };
      },
      getOrchestrationMode() {
        return 'native';
      },
    }),
    requestEligibleHammerWakeImpl: ({ shared }) => { observed = observedFromShared(shared); },
    maybeDispatchAmaCloserImpl: async (payload) => {
      observed = payload;
      return { dispatched: false, reason: 'fixture' };
    },
  });

  const snapshot = await buildAdversarialGateSnapshot(rootDir, {
    repo: repoPath,
    prNumber,
    headSha: candidate?.headSha || null,
    mergeability: candidate,
    labels: labelNames,
    reviewRow,
    includeSettledReview: true,
  });
  return { observed, snapshot, decision: pickAdversarialGateStatus(snapshot) };
}

test('maybeDispatchAmaClosureFor consumes the canonical gate snapshot verdict/head/mergeable matrix', async () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'ama-gate-snapshot-matrix-'));
  try {
    const fixtures = [
      {
        name: 'phantom-verdict-column',
        reviewRow: makeReviewRow({
          reviewer: 'codex',
          reviewer_head_sha: 'head-clean',
          review_body: '## Summary\nClean.\n\n## Verdict\nComment only\n\n## Blocking Issues\n\n- None.',
          last_verdict: undefined,
          remediation_pending: undefined,
        }),
        candidate: {
          headSha: 'head-clean',
          riskClass: 'low',
          prAuthor: 'codex-worker-bot',
          prState: 'open',
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN',
          statusCheckRollup: [],
          branchProtection: { requiredContexts: [] },
          isDraft: false,
        },
        expectedDecision: 'review-settled',
      },
      {
        name: 'stale-reviewed-head',
        reviewRow: makeReviewRow({
          reviewer: 'codex',
          reviewer_head_sha: 'head-reviewed',
          review_body: '## Summary\nClean on the old head.\n\n## Verdict\nComment only',
        }),
        candidate: {
          headSha: 'head-live',
          riskClass: 'low',
          prAuthor: 'codex-worker-bot',
          prState: 'open',
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN',
          statusCheckRollup: [],
          branchProtection: { requiredContexts: [] },
          isDraft: false,
        },
        expectedDecision: 'stale-review-head',
      },
      {
        name: 'mergeable-clean-empty-field',
        reviewRow: makeReviewRow({
          reviewer: 'codex',
          reviewer_head_sha: 'head-clean-status',
          review_body: '## Summary\nClean.\n\n## Verdict\nComment only\n\n## Blocking Issues\n\n- None.',
        }),
        candidate: {
          headSha: 'head-clean-status',
          riskClass: 'low',
          prAuthor: 'codex-worker-bot',
          prState: 'open',
          mergeable: '',
          mergeStateStatus: 'CLEAN',
          statusCheckRollup: [],
          branchProtection: { requiredContexts: [] },
          isDraft: false,
        },
        expectedDecision: 'review-settled',
      },
      {
        name: 'conflicting',
        reviewRow: makeReviewRow({
          reviewer: 'codex',
          reviewer_head_sha: 'head-conflict',
          review_body: '## Summary\nClean.\n\n## Verdict\nComment only\n\n## Blocking Issues\n\n- None.',
        }),
        candidate: {
          headSha: 'head-conflict',
          riskClass: 'low',
          prAuthor: 'codex-worker-bot',
          prState: 'open',
          mergeable: 'CONFLICTING',
          mergeStateStatus: 'CLEAN',
          statusCheckRollup: [],
          branchProtection: { requiredContexts: [] },
          isDraft: false,
        },
        expectedDecision: 'review-settled',
      },
    ];

    for (const fixture of fixtures) {
      const { observed, snapshot, decision } = await observeAmaSnapshotProjection({
        rootDir,
        reviewRow: fixture.reviewRow,
        candidate: fixture.candidate,
      });

      assert.ok(observed, fixture.name);
      assert.equal(decision.reason, fixture.expectedDecision, fixture.name);
      assert.equal(observed.reviewState.verdict, snapshot.settledReview.verdict, fixture.name);
      assert.equal(observed.reviewState.headSha, snapshot.reviewedHeadSha, fixture.name);
      assert.equal(observed.reviewState.remediationPending, snapshot.settledReview.remediationPending, fixture.name);
      assert.equal(observed.reviewState.blockingFindingState, snapshot.settledReview.blockingFindingState, fixture.name);
      assert.equal(observed.reviewState.blockingFindingCount, snapshot.settledReview.blockingFindingCount, fixture.name);
      assert.equal(observed.prMetadata.mergeableState, snapshot.mergeableState, fixture.name);
    }
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('maybeDispatchAmaClosureFor mergeability matrix passes MERGEABLE and CLEAN fallback and blocks CONFLICTING', async () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'ama-gate-mergeability-matrix-'));
  try {
    const baseReviewRow = makeReviewRow({
      reviewer: 'codex',
      reviewer_head_sha: 'head-mergeable',
      review_body: '## Summary\nClean.\n\n## Verdict\nComment only\n\n## Blocking Issues\n\n- None.',
    });
    const baseCandidate = {
      headSha: 'head-mergeable',
      riskClass: 'low',
      prAuthor: 'codex-worker-bot',
      prState: 'open',
      statusCheckRollup: [],
      branchProtection: { requiredContexts: [] },
      isDraft: false,
    };

    const cases = [
      ['MERGEABLE', { mergeable: 'MERGEABLE', mergeStateStatus: 'DIRTY' }, false],
      ['CLEAN fallback', { mergeable: '', mergeStateStatus: 'CLEAN' }, false],
      ['CONFLICTING', { mergeable: 'CONFLICTING', mergeStateStatus: 'CLEAN' }, true],
    ];

    for (const [name, mergeability, shouldBlock] of cases) {
      const { observed } = await observeAmaSnapshotProjection({
        rootDir,
        reviewRow: baseReviewRow,
        candidate: { ...baseCandidate, ...mergeability },
      });
      const eligibility = isEligibleForAmaClosure(
        observed.reviewState,
        observed.prMetadata,
        observed.cfg,
        observed.options,
      );
      assert.equal(eligibility.reasons.includes('pr-not-mergeable'), shouldBlock, name);
    }
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('resolveMergeAgentCoexistenceForWatcher retains AMA ownership after a dispatch failure without a shared successor decision', async () => {
  const decision = await resolveMergeAgentCoexistenceForWatcher({
    reviewStateRow: makeReviewRow(),
    dispatchJob: {
      repo: 'laceyenterprises/adversarial-review',
      prNumber: 53,
      headSha: 'abc123',
      prUpdatedAt: '2026-05-07T12:05:00.000Z',
    },
    candidate: {
      headSha: 'abc123',
      prUpdatedAt: '2026-05-07T12:05:00.000Z',
    },
    labelNames: [],
    mergeAgentRequestEvent: null,
    repoPath: 'laceyenterprises/adversarial-review',
    prNumber: 53,
    currentRevisionRef: 'abc123',
    logger: { log() {}, warn() {}, error() {} },
    maybeDispatchAmaClosureForImpl: async () => ({
      amaEnabled: true,
      dispatched: false,
      reason: 'dispatch-failed',
    }),
  });

  assert.equal(decision.outcome, 'ama-pending');
  assert.equal(decision.amaClosureResult.reason, 'dispatch-failed');
  assert.equal(decision.dispatchEnv, undefined);
});

test('resolveMergeAgentCoexistenceForWatcher treats eligible clean AMA dispatch as terminal, not await-operator', async () => {
  const decision = await resolveMergeAgentCoexistenceForWatcher({
    reviewStateRow: makeReviewRow(),
    dispatchJob: {
      repo: 'laceyenterprises/adversarial-review',
      prNumber: 53,
      headSha: 'abc123',
      prUpdatedAt: '2026-05-07T12:05:00.000Z',
    },
    candidate: {
      headSha: 'abc123',
      mergeStateStatus: 'CLEAN',
      prUpdatedAt: '2026-05-07T12:05:00.000Z',
    },
    labelNames: [],
    mergeAgentRequestEvent: null,
    repoPath: 'laceyenterprises/adversarial-review',
    prNumber: 53,
    currentRevisionRef: 'abc123',
    logger: { log() {}, warn() {}, error() {} },
    maybeDispatchAmaClosureForImpl: async () => ({
      amaEnabled: true,
      dispatched: true,
      dispatchId: 'lrq_clean',
      workerClass: 'codex',
    }),
  });

  assert.equal(decision.outcome, 'ama-dispatched');
  assert.notEqual(decision.outcome, 'await-operator');
});

test('AMAGAP-01: resolveMergeAgentCoexistenceForWatcher supplies a default bounded AMA operation timeout', async () => {
  let observedTimeout = null;
  await resolveMergeAgentCoexistenceForWatcher({
    reviewStateRow: makeReviewRow(),
    dispatchJob: {
      repo: 'laceyenterprises/adversarial-review',
      prNumber: 53,
      headSha: 'abc123',
      prUpdatedAt: '2026-05-07T12:05:00.000Z',
    },
    candidate: {
      headSha: 'abc123',
      mergeStateStatus: 'CLEAN',
      prUpdatedAt: '2026-05-07T12:05:00.000Z',
    },
    labelNames: [],
    mergeAgentRequestEvent: null,
    repoPath: 'laceyenterprises/adversarial-review',
    prNumber: 53,
    currentRevisionRef: 'abc123',
    logger: { log() {}, warn() {}, error() {} },
    maybeDispatchAmaClosureForImpl: async ({ operationTimeoutMs }) => {
      observedTimeout = operationTimeoutMs;
      return { amaEnabled: true, dispatched: false, skipMergeAgent: true, reason: 'not-eligible' };
    },
  });

  assert.equal(observedTimeout, DEFAULT_AMA_CLOSURE_OPERATION_TIMEOUT_MS);
});

function postedReviewDaemonFixture(t, runDaemonCleanMergeAttemptImpl, {
  closureOverrides = {}, queueOptions, ...coexistenceOverrides
} = {}) {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'posted-daemon-merge-'));
  const queue = createAmaHammerBackgroundQueue(queueOptions);
  t.after(async () => {
    queue.shutdown();
    await queue.drain();
    rmSync(rootDir, { recursive: true, force: true });
  });
  const messages = [];
  const log = message => messages.push(String(message));
  const logger = { log, warn: log, info: log, error: log };
  const reviewBody = '## Verdict\nComment only\n\n## Blocking Issues\n\n- None.\n\n## Non-blocking Issues\n\n- None.';
  const row = makeReviewRow({ last_verdict: 'Comment only', risk_class: 'low', remediation_pending: 0,
    reviewer: 'claude', reviewer_head_sha: 'abc123', review_body: reviewBody });
  const candidate = { repoPath: row.repo, headSha: 'abc123', baseBranch: 'main', riskClass: 'low',
    prAuthor: 'codex-worker-bot', prState: 'open', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
    statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' }],
    branchProtection: { requiredContexts: [] }, isDraft: false, prUpdatedAt: '2026-05-07T12:05:00.000Z' };
  const dispatch = (options = {}) => maybeDispatchAmaClosureFor({
    rootDir, repoPath: row.repo, prNumber: row.pr_number, candidate, reviewStateRow: row,
    currentRevisionRef: candidate.headSha, labelNames: [], logger, backgroundDaemonMerge: true,
    amaHammerBackgroundQueueImpl: () => queue, runDaemonCleanMergeAttemptImpl,
    fetchLatestHeadReviewBodiesImpl: async () => [reviewBody],
    loadConfigImpl: () => ({ getMergeAuthorityConfig: () => ({ enabled: true,
      eligibility: { riskClasses: ['low', 'medium', 'high', 'critical'], highRiskRequiresTwoKey: false },
      branchProtection: { required: false } }) }),
    ...options,
    ...closureOverrides,
  });
  const pass = (labelNames = []) => handlePostedReviewRow({ rootDir, repoPath: row.repo, prNumber: row.pr_number,
    existing: row, currentRevisionRef: candidate.headSha, expectedHead: candidate.headSha, logger, labelNames,
    currentReviewRowReader: () => row,
    projectGateStatusSafe: async () => ({ decision: { state: 'success' } }),
    fetchMergeAgentCandidateImpl: async () => candidate,
    buildMergeAgentDispatchJobImpl: () => ({ repo: row.repo, prNumber: row.pr_number, headSha: candidate.headSha }),
    dispatchMergeAgentForPRImpl: () => assert.fail('daemon must retain ownership'),
    resolveMergeAgentCoexistenceForWatcherImpl: args => resolveMergeAgentCoexistenceForWatcher({
      ...args, operationTimeoutMs: 10,
      amaHammerBackgroundQueueImpl: () => queue,
      recoverAmaAutomationImpl: () => assert.fail('daemon work must not enter automated recovery'),
      recoverOrphanImpl: async () => null,
      maybeDispatchAmaClosureForImpl: dispatch,
      ...coexistenceOverrides,
    }),
  });
  return { pass, dispatch, queue, candidate, messages, rootDir, row, logger };
}

test('background queue fences both active jobs and settled receipts by kind', async () => {
  const queue = createAmaHammerBackgroundQueue();
  const key = 'owner/repo#53@abc123';
  const { promise, resolve } = Promise.withResolvers();
  queue.submit({ key, kind: 'hammer', run: () => promise });
  assert.equal(queue.submit({ key, kind: 'daemon-merge', run: () => assert.fail('overlapping merge') }).state,
    'blocked-by-kind');
  resolve({ reason: 'dispatch-attempt-cap' });
  await queue.drain();
  assert.equal(queue.takeSettled(key, 'daemon-merge'), null);

  queue.submit({ key, kind: 'daemon-merge', run: () => ({ reason: 'pr-head-moved' }) });
  await queue.drain();
  assert.equal(queue.takeSettled(key, 'hammer').result.reason, 'dispatch-attempt-cap');
  assert.equal(queue.takeSettled(key, 'hammer'), null);
  assert.equal(queue.takeSettled(key, 'daemon-merge').result.reason, 'pr-head-moved');
});

test('background timeout is visible only to submissions of the same kind', async t => {
  const clock = new FakeClock(t, { wall: Date.now() });
  const queue = createAmaHammerBackgroundQueue();
  const key = 'owner/repo#53@abc123';
  const { promise, resolve } = Promise.withResolvers();
  const error = new Error('daemon timed out');
  const unexpectedRun = () => assert.fail('an unwinding daemon still owns the slot');
  try {
    queue.submit({ key, kind: 'daemon-merge', run: () => promise, timeoutMs: 25,
      deadlineError: () => error });
    await clock.advance(25);
    assert.equal(queue.snapshot().running, 1);
    assert.deepEqual(queue.submit({ key, kind: 'daemon-merge', run: unexpectedRun }),
      { state: 'timed-out', key, error });
    assert.deepEqual(queue.submit({ key, kind: 'hammer', run: unexpectedRun }),
      { state: 'blocked-by-kind', key });
  } finally {
    resolve();
    await queue.drain();
  }
});

test('a queued daemon keeps its position while eligible and yields to a same-head hold or CI repair', async t => {
  let daemonAttempts = 0;
  const { pass, queue, candidate } = postedReviewDaemonFixture(t, async () => {
    daemonAttempts += 1;
    return { disposition: 'failed-closed', reason: 'ci-not-green' };
  }, {
    queueOptions: { maxConcurrent: 1 },
    closureOverrides: {
      maybeDispatchAmaCloserImpl: async () => ({ dispatched: true, launchRequestId: 'lrq_ci_repair' }),
      resolveAmaHammerDispatchModeImpl: () => 'inline',
    },
  });
  const blocker = Promise.withResolvers();
  const submit = t.mock.method(queue, 'submit');
  queue.submit({ key: 'earlier-pr', run: () => blocker.promise });
  try {
    assert.equal((await pass()).amaClosureResult.backgroundMerge.state, 'queued');
    const { key } = submit.mock.calls[1].result;
    assert.equal((await pass()).amaClosureResult.backgroundMerge.state, 'queued');
    assert.equal(submit.mock.callCount(), 2);
    assert.equal((await pass(['no-merge-hold'])).amaClosureResult.reason, 'hold-label');
    assert.equal(queue.get(key, 'daemon-merge'), null);

    assert.equal((await pass()).amaClosureResult.backgroundMerge.state, 'queued');
    candidate.statusCheckRollup = [{ ...candidate.statusCheckRollup[0], conclusion: 'FAILURE' }];
    assert.equal((await pass()).outcome, 'ama-dispatched');
    assert.equal(queue.get(key, 'daemon-merge'), null);
    assert.equal(queue.snapshot().running, 1);
  } finally {
    blocker.resolve();
    await queue.drain();
  }
  assert.equal(daemonAttempts, 0);
});

for (const route of ['stacked-base hold', 'recorded Hammer hold']) {
  test(`a queued daemon yields to a same-head ${route}`, async t => {
    let daemonAttempts = 0;
    let recordedStop = null;
    const { pass, queue, candidate } = postedReviewDaemonFixture(t, async () => {
      daemonAttempts += 1;
      return { disposition: 'failed-closed', reason: 'test' };
    }, {
      queueOptions: { maxConcurrent: 1 },
      closureOverrides: {
        readHammerStopForHeadImpl: () => recordedStop,
        evaluateHammerStopHoldImpl: async () => ({ action: 'hold' }),
      },
    });
    const blocker = Promise.withResolvers();
    queue.submit({ key: 'earlier-pr', run: () => blocker.promise });
    try {
      const initial = await pass();
      const { key, state } = initial.amaClosureResult.backgroundMerge;
      assert.equal(state, 'queued');
      if (route === 'stacked-base hold') {
        candidate.stackedBaseHold = { reason: 'stacked-base-hold', skipMergeAgent: true, needsOperator: true };
      } else {
        recordedStop = { baselineFailureBase: 'base-sha' };
      }
      const result = await pass();
      assert.equal(result.amaClosureResult.reason, route === 'stacked-base hold' ? 'stacked-base-hold' : 'waiting-on-main');
      assert.equal(queue.get(key, 'daemon-merge'), null);
    } finally {
      blocker.resolve();
      await queue.drain();
    }
    assert.equal(daemonAttempts, 0);
  });
}

for (const route of ['direct stacked-base hold', 'exact-head review handoff']) {
  test(`closure dispatch withdraws a queued daemon for ${route}`, async t => {
    const { dispatch, queue, rootDir, row, candidate } = postedReviewDaemonFixture(t, () => {
      assert.fail('closure must withdraw the daemon before it starts');
    }, { queueOptions: { maxConcurrent: 1 } });
    const blocker = Promise.withResolvers();
    const runDaemon = t.mock.fn();
    const reviewedHead = 'a'.repeat(40);
    const headSha = 'b'.repeat(40);
    const key = amaHammerBackgroundKey({ repo: row.repo, prNumber: row.pr_number, headSha });
    queue.submit({ key: 'earlier-pr', run: () => blocker.promise });
    try {
      assert.equal(queue.submit({ key, kind: 'daemon-merge', run: runDaemon }).state, 'queued');
      candidate.headSha = headSha;
      if (route === 'direct stacked-base hold') {
        candidate.stackedBaseHold = { reason: 'stacked-base-hold', skipMergeAgent: true, needsOperator: true };
        assert.equal((await dispatch({ reviewStateRow: { ...row, reviewer_head_sha: headSha } })).reason, 'stacked-base-hold');
      } else {
        const db = openReviewStateDb(rootDir);
        try {
          ensureReviewStateSchema(db);
          db.prepare(`INSERT INTO reviewed_prs
            (repo, pr_number, reviewed_at, reviewer, pr_state, review_status, revision_ref, reviewer_head_sha)
            VALUES (?, ?, '2026-05-07T12:00:00Z', 'claude', 'open', 'posted', ?, ?)`)
            .run(row.repo, row.pr_number, reviewedHead, reviewedHead);
          const result = await dispatch({
            env: {},
            reviewStateDb: db,
            reviewStateRow: { ...row, revision_ref: reviewedHead, reviewer_head_sha: reviewedHead },
            proveCloserAuthoredStaleHeadImpl: async () => ({
              proven: true, reason: 'hammer-app-attestation-chain', currentHeadHammerPublicationOnly: true,
            }),
            fetchHeadCloserVerifiedCommitImpl: async () => ({
              sha: headSha, parentCount: 1, parentSha: reviewedHead, changedFiles: ['src/example.mjs'],
            }),
          });
          assert.equal(result.reason, 'exact-head-review-queued');
          assert.equal(result.headSha, headSha);
          assert.deepEqual(db.prepare('SELECT review_status, revision_ref FROM reviewed_prs').get(),
            { review_status: 'pending', revision_ref: headSha });
        } finally {
          db.close();
        }
      }
      assert.equal(queue.get(key, 'daemon-merge'), null);
    } finally {
      blocker.resolve();
      await queue.drain();
    }
    assert.equal(runDaemon.mock.callCount(), 0);
  });
}

test('a daemon that starts while evaluating a recorded Hammer hold reports in-flight', async t => {
  const blocker = Promise.withResolvers();
  const started = Promise.withResolvers();
  const completion = Promise.withResolvers();
  let recordedStop = null;
  const { pass, queue } = postedReviewDaemonFixture(t, ({ signal }) => {
    started.resolve(signal);
    return completion.promise;
  }, {
    queueOptions: { maxConcurrent: 1 },
    closureOverrides: {
      readHammerStopForHeadImpl: () => recordedStop,
      evaluateHammerStopHoldImpl: async () => {
        blocker.resolve();
        await started.promise;
        return { action: 'hold' };
      },
    },
  });
  queue.submit({ key: 'earlier-pr', run: () => blocker.promise });
  try {
    const { key, state } = (await pass()).amaClosureResult.backgroundMerge;
    assert.equal(state, 'queued');
    recordedStop = { baselineFailureBase: 'base-sha' };
    const { amaClosureResult } = await pass();
    assert.deepEqual(amaClosureResult.backgroundMerge, { key, state: 'in-flight' });
    assert.equal(queue.get(key, 'daemon-merge').state, 'running');
    assert.equal((await started.promise).aborted, false);
  } finally {
    blocker.resolve();
    completion.resolve({ disposition: 'failed-closed', reason: 'hold-label' });
    await queue.drain();
  }
});

test('a queued daemon that starts during the route recheck retains execution ownership', async t => {
  const blocker = Promise.withResolvers();
  const started = Promise.withResolvers();
  const completion = Promise.withResolvers();
  let rechecking = false;
  const { pass, queue, row } = postedReviewDaemonFixture(t, ({ signal }) => {
    started.resolve(signal);
    return completion.promise;
  }, {
    queueOptions: { maxConcurrent: 1 },
    closureOverrides: {
      fetchLatestHeadReviewBodiesImpl: async () => {
        if (rechecking) {
          blocker.resolve();
          await started.promise;
        }
        return [row.review_body];
      },
    },
  });
  queue.submit({ key: 'earlier-pr', run: () => blocker.promise });
  try {
    assert.equal((await pass()).amaClosureResult.backgroundMerge.state, 'queued');
    rechecking = true;
    const result = await pass(['no-merge-hold']);
    assert.equal(result.amaClosureResult.backgroundMerge.state, 'in-flight');
    assert.equal((await started.promise).aborted, false);
  } finally {
    blocker.resolve();
    completion.resolve({ disposition: 'failed-closed', reason: 'hold-label' });
    await queue.drain();
  }
});

test('a queued daemon sizes its lane wait from the execution bound assigned at submission', async t => {
  const { pass, queue } = postedReviewDaemonFixture(t, async ({ laneWaitMs }) => ({
    disposition: 'deferred', reason: 'owner-operation-in-flight', outcome: 'lane-busy', waitedMs: laneWaitMs,
  }), { queueOptions: { maxConcurrent: 1 } });
  const blocker = Promise.withResolvers();
  queue.submit({ key: 'earlier-pr', run: () => blocker.promise });
  try {
    const { backgroundMerge } = (await pass()).amaClosureResult;
    const { key } = backgroundMerge;
    assert.equal(backgroundMerge.state, 'queued');
    const { boundMs } = queue.get(key, 'daemon-merge');
    assert.equal(boundMs, 120_000);
    underMaxLoad(t);
    blocker.resolve();
    await queue.drain();
    const { ok, result } = queue.takeSettled(key, 'daemon-merge');
    assert.equal(ok, true);
    assert.equal(result.outcome, 'lane-busy');
    assert.equal(result.waitedMs, boundMs / 4);
  } finally {
    blocker.resolve();
    await queue.drain();
  }
});

for (const [reason, nextBase] of [['pr-base-moved', 'release'], ['live-base-unresolved', 'main']]) {
  test(`posted review retries ${reason} on the next poll using the current base`, async t => {
    const attempts = [];
    const { pass, queue, candidate } = postedReviewDaemonFixture(t, async ({ candidate }) => {
      attempts.push({ head: candidate.headSha, base: candidate.baseBranch });
      if (attempts.length === 1) {
        return { disposition: 'deferred', reason, mergeNotInvoked: true };
      }
      return { disposition: 'merged', reason: 'merged', merged: true, remoteMergedConfirmed: true };
    });
    const first = (await pass()).amaClosureResult.backgroundMerge;
    await queue.drain();
    candidate.baseBranch = nextBase;
    const retry = (await pass()).amaClosureResult;
    assert.equal(retry.backgroundMerge?.key, first.key);
    assert.equal(retry.backgroundMerge?.state, 'started');
    assert.equal(retry.daemonCleanMerge?.reason, reason);
    await queue.drain();
    assert.deepEqual(attempts, [{ head: candidate.headSha, base: 'main' }, { head: candidate.headSha, base: nextBase }]);
    assert.equal((await pass()).prTerminal, true);
  });
}

test('posted review stops resubmitting a base deferral after three re-attempts', async t => {
  const { pass, queue } = postedReviewDaemonFixture(t, async () => ({
    disposition: 'deferred', reason: 'live-base-unresolved', mergeNotInvoked: true,
  }));
  const submit = t.mock.method(queue, 'submit');
  for (let attempt = 0; attempt < 4; attempt++) {
    assert.equal((await pass()).amaClosureResult.backgroundMerge?.state, 'started');
    await queue.drain();
  }
  const { amaClosureResult } = await pass();
  assert.equal(submit.mock.callCount(), 4);
  assert.equal(amaClosureResult.daemonCleanMerge?.nonGateRetries, 3);
  assert.equal(amaClosureResult.nextAction?.reason, 'snapshot-refresh');
});

test('posted review releases a slow daemon merge and reuses the in-flight entry', async t => {
  const clock = new FakeClock(t, { wall: Date.now() });
  let merges = 0;
  let attempts = 0;
  let mergeSignal;
  const { pass, queue, candidate, messages } = postedReviewDaemonFixture(t, async ({ signal }) => {
    attempts += 1;
    mergeSignal = signal;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 25);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(signal.reason);
      }, { once: true });
    });
    signal.throwIfAborted();
    merges += 1;
    candidate.prState = 'merged';
    return { disposition: 'merged', reason: 'merged', merged: true, remoteMergedConfirmed: true };
  });
  const submit = t.mock.method(queue, 'submit');

  const first = await pass();
  assert.equal(first.outcome, 'ama-pending');
  assert.equal(first.amaClosureResult.reason, AMA_HAMMER_BACKGROUND_REASON);
  assert.equal(merges, 0);
  await clock.advance(15);
  const second = await pass();
  assert.equal(second.outcome, 'ama-pending');
  assert.equal(second.amaClosureResult.reason, AMA_HAMMER_BACKGROUND_REASON);
  assert.equal(second.amaClosureResult.backgroundMerge.state, 'in-flight');
  assert.equal(submit.mock.callCount(), 1);
  assert.equal(mergeSignal.aborted, false);
  await clock.advance(10);
  await queue.drain();
  assert.equal(attempts, 1);
  assert.equal(merges, 1);
  assert.equal((await pass()).prTerminal, true);
  assert.match(messages.join('\n'), /AMA daemon background merge settled .*disposition=merged/);
  assert.doesNotMatch(messages.join('\n'), /pending-required-checks|recovery-exhausted|coexistence operation timed out/);
});

test('posted review keeps the real daemon gate reason when the head moves before execution', async t => {
  const { pass, queue, messages } = postedReviewDaemonFixture(t, input => runDaemonCleanMergeAttempt({
    ...input, fetchRollupImpl: async () => ({ state: 'OPEN', headSha: 'different-head', mergeable: 'MERGEABLE' }),
    acquireMergeLeaseImpl: () => assert.fail('a moved head must not acquire the merge lease'),
    execFileImpl: () => assert.fail('a moved head must not reach GitHub mutation'),
  }));
  assert.equal((await pass()).amaClosureResult.reason, AMA_HAMMER_BACKGROUND_REASON);
  await queue.drain();
  const settled = await pass();
  assert.equal(settled.amaClosureResult.daemonCleanMerge.reason, 'pr-head-moved');
  assert.match(messages.join('\n'), /AMA daemon background merge settled .*reason=pr-head-moved/);
});

test('a hammer pass discards an obsolete daemon refusal at the same head', async t => {
  const { pass, queue, candidate } = postedReviewDaemonFixture(t, async () => ({
    disposition: 'failed-closed', reason: 'ci-not-green',
  }), {
    closureOverrides: {
      maybeDispatchAmaCloserImpl: async () => ({ dispatched: true, launchRequestId: 'lrq_ci_repair' }),
      resolveAmaHammerDispatchModeImpl: () => 'inline',
    },
  });
  const submit = t.mock.method(queue, 'submit');
  assert.equal((await pass()).amaClosureResult.reason, AMA_HAMMER_BACKGROUND_REASON);
  await queue.drain();
  const { key } = submit.mock.calls[0].result;
  const green = candidate.statusCheckRollup;
  candidate.statusCheckRollup = [{ ...green[0], conclusion: 'FAILURE' }];
  assert.equal((await pass()).outcome, 'ama-dispatched');
  assert.equal(queue.get(key, 'daemon-merge'), null);
  candidate.statusCheckRollup = green;
  assert.equal((await pass()).amaClosureResult.reason, AMA_HAMMER_BACKGROUND_REASON);
  assert.equal(submit.mock.callCount(), 2);
});

test('a contended daemon refreshes its FIFO reservation for three re-attempts, then refreshes the snapshot', async t => {
  const clock = new FakeClock(t, { wall: Date.now() });
  const pollIntervalMs = 300_000;
  const { pass, queue, rootDir, row } = postedReviewDaemonFixture(t, async input => {
    const lease = acquireDaemonMergeLease({ ...lane, holderPr: input.prNumber,
      holderHead: input.currentPrHeadSha, pollIntervalMs, now: new Date().toISOString() });
    assert.equal(lease.acquired, false);
    return { disposition: 'deferred', reason: 'lease-contended',
      waitMessage: `waiting for the merge lease, position ${lease.queuePosition}` };
  }, { recoverAmaAutomationImpl: async ({ result }) => ({ outcome: 'ama-pending', amaClosureResult: result }) });
  const lane = { rootDir, repo: row.repo, base: 'main', holderPid: process.pid };
  assert.equal(acquireMergeLease({ ...lane, holderPr: 52, holderHead: 'busy',
    deadlineSeconds: 3600, now: new Date().toISOString() }).acquired, true);
  const submit = t.mock.method(queue, 'submit');
  assert.equal((await pass()).amaClosureResult.reason, AMA_HAMMER_BACKGROUND_REASON);
  await queue.drain();
  const [first] = readMergeLeaseWaiters(rootDir, lane);
  assert.equal(first.pr, row.pr_number);
  for (const count of [2, 3, 4]) {
    await clock.advance(pollIntervalMs + 1000);
    const result = (await pass()).amaClosureResult;
    assert.equal(result.reason, AMA_HAMMER_BACKGROUND_REASON);
    assert.equal(result.daemonCleanMerge.reason, 'lease-contended');
    assert.equal(submit.mock.callCount(), count);
    await queue.drain();
    const [refreshed] = readMergeLeaseWaiters(rootDir, lane);
    assert.equal(refreshed.arrivedAt, first.arrivedAt);
    assert.equal(refreshed.updatedAt, new Date().toISOString());
  }
  const consumed = (await pass()).amaClosureResult;
  assert.notEqual(consumed.reason, AMA_HAMMER_BACKGROUND_REASON);
  assert.equal(submit.mock.callCount(), 4);
  assert.ok(refreshCycles(rootDir, row) >= 1, 'the exhausted lease wait records refresh debt');
});

// DAEMONLANEBUSY-01: a settled lane-busy decline never evaluated the merge.
const LANE_BUSY = { ok: false, reason: 'owner-operation-in-flight', taken: false, dispatched: false, skipMergeAgent: true };
function refreshCycles(rootDir, row) {
  const dir = path.join(rootDir, 'data', 'ama-closure-waits');
  const file = path.join(dir, createHash('sha256').update(`${row.repo}#${row.pr_number}`).digest('hex') + '.db');
  if (!existsSync(file)) return 0;
  const db = new Database(file, { readonly: true });
  try {
    return db.prepare("SELECT name FROM sqlite_master WHERE name='refresh_cycle'").get()
      ? db.prepare('SELECT coalesce(max(cycles),0) AS n FROM refresh_cycle').get().n : 0;
  } finally { db.close(); }
}

test('a settled lane-busy daemon merge retries the same head on the next pass and records no refresh debt', async t => {
  const calls = [];
  const { pass, queue, candidate, rootDir, row } = postedReviewDaemonFixture(t, async input => {
    calls.push(input.currentPrHeadSha);
    if (calls.length <= 4) return { ...LANE_BUSY, outcome: calls.length > 1 ? 'lane-busy' : undefined };
    candidate.prState = 'merged';
    return { disposition: 'merged', reason: 'merged', merged: true, remoteMergedConfirmed: true };
  });
  const submit = t.mock.method(queue, 'submit');
  assert.equal((await pass()).amaClosureResult.reason, AMA_HAMMER_BACKGROUND_REASON);
  await queue.drain();
  for (const count of [2, 3, 4, 5]) {
    const retried = (await pass()).amaClosureResult;
    assert.equal(retried.reason, AMA_HAMMER_BACKGROUND_REASON, 'the busy settlement is retried, not consumed');
    assert.equal(submit.mock.callCount(), count);
    await queue.drain();
    assert.equal(refreshCycles(rootDir, row), 0);
  }
  assert.equal(submit.mock.calls[0].arguments[0].timeoutMs > 0, true);
  assert.equal((await pass()).prTerminal, true);
  assert.deepEqual(calls, Array(5).fill('abc123'));
  assert.equal(refreshCycles(rootDir, row), 0);
});

// DAEMONLANEBUSY-01: an identity decline is not a gate fact either.
const IDENTITY_DECLINE = { disposition: 'not-taken', reason: 'worker-identity-unresolved',
  reasons: ['worker-observation-inconclusive'], ok: false, taken: false, dispatched: false, skipMergeAgent: true };

test('an identity decline is retried once the identity evidence appears for the same head', async t => {
  const calls = [];
  let identityRestored = false;
  const { pass, queue, candidate } = postedReviewDaemonFixture(t, async input => {
    calls.push(input.currentPrHeadSha);
    if (!identityRestored) return { ...IDENTITY_DECLINE };
    candidate.prState = 'merged';
    return { disposition: 'merged', reason: 'merged', merged: true, remoteMergedConfirmed: true };
  });
  const submit = t.mock.method(queue, 'submit');
  assert.equal((await pass()).amaClosureResult.reason, AMA_HAMMER_BACKGROUND_REASON);
  await queue.drain();
  assert.equal((await pass()).amaClosureResult.reason, AMA_HAMMER_BACKGROUND_REASON, 'retried, not consumed');
  await queue.drain();
  identityRestored = true;
  assert.equal((await pass()).amaClosureResult.reason, AMA_HAMMER_BACKGROUND_REASON);
  await queue.drain();
  assert.equal((await pass()).prTerminal, true);
  assert.equal(submit.mock.callCount(), 3);
  assert.deepEqual(calls, ['abc123', 'abc123', 'abc123']);
});

test('an identity decline whose evidence stays absent fails closed on every bounded re-attempt, then takes the ordinary path', async t => {
  let attempts = 0;
  const { pass, queue } = postedReviewDaemonFixture(t, async () => {
    attempts += 1;
    return { ...IDENTITY_DECLINE };
  }, { recoverAmaAutomationImpl: async ({ result }) => ({ outcome: 'ama-pending', amaClosureResult: result }) });
  const submit = t.mock.method(queue, 'submit');
  for (let i = 0; i <= 3; i++) {
    assert.equal((await pass()).amaClosureResult.reason, AMA_HAMMER_BACKGROUND_REASON, `attempt ${i + 1}`);
    await queue.drain();
  }
  const consumed = (await pass()).amaClosureResult;
  assert.notEqual(consumed.reason, AMA_HAMMER_BACKGROUND_REASON, 'the bound ends the re-attempts');
  assert.equal(submit.mock.callCount(), 4);
  assert.equal(attempts, 4);
  assert.notEqual(consumed.merged, true);
});

test('a head that moves while the daemon waits for the lane is never merged', async t => {
  const wakes = [];
  const watch = t.mock.method(nodeFs, 'watch', (_path, listener) => { wakes.push(listener); return { on() {}, close() {} }; });
  syncBuiltinESMExports();
  t.after(() => { watch.mock.restore(); syncBuiltinESMExports(); });
  const { pass, queue, rootDir, messages, row } = postedReviewDaemonFixture(t, input => runDaemonCleanMergeAttempt({
    ...input, fetchRollupImpl: async () => ({ state: 'OPEN', headSha: 'moved-head', mergeable: 'MERGEABLE' }),
    acquireMergeLeaseImpl: () => assert.fail('a moved head must not acquire the merge lease'),
    execFileImpl: () => assert.fail('a moved head must not reach GitHub mutation'),
  }));
  const store = openFinalizationQueueStore({ rootDir });
  const release = resolveQueueOwnerAdapter(store).tryLock({ repository: row.repo, base: 'main' });
  t.after(() => store.close());
  assert.equal(typeof release, 'function');
  assert.equal((await pass()).amaClosureResult.reason, AMA_HAMMER_BACKGROUND_REASON);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(queue.snapshot().running, 1, 'the attempt waits on the busy lane');
  release();
  wakes.splice(0).forEach(listener => listener());
  await queue.drain();
  assert.equal((await pass()).amaClosureResult.daemonCleanMerge.reason, 'pr-head-moved');
  assert.match(messages.join('\n'), /AMA daemon background merge settled .*reason=pr-head-moved/);
});

test('a settled daemon refusal for red checks refreshes the snapshot without immediately retrying', async t => {
  let attempts = 0;
  const { pass, queue, rootDir, row } = postedReviewDaemonFixture(t, async () => {
    attempts += 1;
    return { disposition: 'not-taken', reason: 'not-eligible', reasons: ['ci-not-green'] };
  }, { recoverAmaAutomationImpl: async ({ result }) => ({ outcome: 'ama-pending', amaClosureResult: result }) });
  const submit = t.mock.method(queue, 'submit');
  assert.equal((await pass()).amaClosureResult.reason, AMA_HAMMER_BACKGROUND_REASON);
  await queue.drain();
  const consumed = (await pass()).amaClosureResult;
  assert.notEqual(consumed.reason, AMA_HAMMER_BACKGROUND_REASON);
  assert.equal(consumed.daemonCleanMerge, undefined);
  assert.equal(submit.mock.callCount(), 1);
  assert.equal(attempts, 1);
  assert.ok(refreshCycles(rootDir, row) >= 1, 'a real gate refusal accrues refresh debt');
});

test('non-queue daemon attempts retain the caller operation deadline', async t => {
  const clock = new FakeClock(t, { wall: Date.now() });
  const running = Promise.withResolvers();
  let mergeSignal;
  const { pass, queue } = postedReviewDaemonFixture(t, ({ signal }) => {
    mergeSignal = signal;
    running.resolve();
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  }, {
    backgroundDaemonMerge: false,
    recoverAmaAutomationImpl: async ({ result }) => ({ outcome: 'ama-pending', amaClosureResult: result }),
  });
  const result = pass();
  await running.promise;
  await clock.advance(10);
  assert.equal((await result).amaClosureResult.timedOutOperation, 'daemon-clean-merge-attempt');
  assert.equal(mergeSignal.aborted, true);
  assert.deepEqual(queue.snapshot().keys, []);
});

test('posted review records no-progress debt when background daemon attempts reject', async t => {
  let attempts = 0;
  const { pass, queue, rootDir, candidate, row, logger, messages } = postedReviewDaemonFixture(t, async () => {
    attempts += 1;
    throw new Error('waiter data unreadable');
  });
  const lane = createNoProgressLaneGate({ rootDir, logger, readReviewRow: () => row });
  const handler = { repoPath: row.repo, prNumber: row.pr_number, headSha: candidate.headSha };
  for (const attempt of [1, 2]) {
    const waiting = await pass();
    assert.equal(waiting.amaClosureResult.reason, AMA_HAMMER_BACKGROUND_REASON);
    assert.equal(await lane.record(handler, { value: waiting }), null);
    await queue.drain();
    const failed = await pass();
    assert.equal(failed, undefined);
    assert.equal(attempts, attempt, 'the consuming pass must not resubmit');
    const debt = await lane.record(handler, { value: failed });
    assert.equal(debt.noProgressTicks, attempt - 1, 'the first failure establishes the lane baseline');
  }
  assert.match(messages.join('\n'), /merge-agent dispatch check failed.*\nwaiter data unreadable/);
});

test('posted review reports the daemon deadline while concrete cancellation retains the queue slot', async t => {
  const clock = new FakeClock(t, { wall: Date.now() });
  const { promise, resolve } = Promise.withResolvers();
  t.after(resolve);
  let mergeSignal;
  const { pass, queue, messages } = postedReviewDaemonFixture(t, ({ signal }) => {
    mergeSignal = signal;
    return promise;
  }, {
    recoverAmaAutomationImpl: async ({ result }) => ({ outcome: 'ama-pending', amaClosureResult: result }),
  });
  const submit = t.mock.method(queue, 'submit');
  assert.equal((await pass()).amaClosureResult.reason, AMA_HAMMER_BACKGROUND_REASON);
  const { key, boundMs } = submit.mock.calls[0].result;
  await clock.advance(boundMs);
  assert.equal(mergeSignal.aborted, true);
  assert.equal(queue.snapshot().running, 1);
  assert.equal((await pass()).amaClosureResult.timedOutOperation, 'daemon-clean-merge-attempt');
  assert.equal(submit.mock.callCount(), 1);

  resolve({ disposition: 'deferred', reason: 'operation-aborted' });
  await queue.drain();
  assert.equal(queue.get(key, 'daemon-merge').state, 'settled');
  assert.equal((await pass()).amaClosureResult.reason, 'ama-coexistence-operation-timeout');
  assert.equal(submit.mock.callCount(), 1);
  assert.match(messages.join('\n'), /AMA daemon background merge settled .*error=.*timed out/);
});

test('a daemon merge confirmed after its deadline settles as merged', async t => {
  const clock = new FakeClock(t, { wall: Date.now() });
  const completion = Promise.withResolvers();
  let signal;
  const { pass, queue, messages } = postedReviewDaemonFixture(t, input => {
    signal = input.signal;
    return completion.promise;
  });
  const submit = t.mock.method(queue, 'submit');
  let key;
  try {
    await pass();
    ({ key } = submit.mock.calls[0].result);
    await clock.advance(submit.mock.calls[0].result.boundMs);
    assert.equal(signal.aborted, true);
  } finally {
    completion.resolve({ disposition: 'merged', reason: 'merged', remoteMergedConfirmed: true });
  }
  await queue.drain();
  assert.equal(queue.takeSettled(key, 'daemon-merge').result.disposition, 'merged');
  assert.match(messages.join('\n'), /AMA daemon background merge settled .*disposition=merged/);
});

test('RVCOEX-01: resolveMergeAgentCoexistenceForWatcher propagates live review reconcile timeouts', async () => {
  const warnings = [];
  let cleanMergeInvoked = false;
  const decision = await resolveMergeAgentCoexistenceForWatcher({
    reviewStateRow: makeReviewRow({
      last_verdict: 'Comment only',
      risk_class: 'low',
      remediation_pending: 0,
      reviewer: 'claude',
      reviewer_head_sha: 'abc123',
      review_body: '## Verdict\nComment only\n\n## Blocking Issues\n\n- None.\n\n## Non-blocking Issues\n\n- None.',
    }),
    dispatchJob: {
      repo: 'laceyenterprises/adversarial-review',
      prNumber: 53,
      headSha: 'abc123',
      prUpdatedAt: '2026-05-07T12:05:00.000Z',
    },
    candidate: {
      headSha: 'abc123',
      riskClass: 'low',
      prAuthor: 'codex-worker-bot',
      prState: 'open',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' }],
      branchProtection: { requiredContexts: [] },
      isDraft: false,
      prUpdatedAt: '2026-05-07T12:05:00.000Z',
    },
    labelNames: [],
    mergeAgentRequestEvent: null,
    repoPath: 'laceyenterprises/adversarial-review',
    prNumber: 53,
    currentRevisionRef: 'abc123',
    logger: { log() {}, warn: (m) => warnings.push(String(m)), error() {} },
    operationTimeoutMs: 10,
    operationTracker: {},
    maybeDispatchAmaClosureForImpl: (args) => maybeDispatchAmaClosureFor({
      ...args,
      fetchLatestHeadReviewBodiesImpl: (_repo, _pr, _head, { signal }) => new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
      loadConfigImpl: () => ({
        getMergeAuthorityConfig() {
          return {
            enabled: true,
            eligibility: {
              riskClasses: ['low', 'medium', 'high', 'critical'],
              highRiskRequiresTwoKey: false,
            },
            branchProtection: { required: false },
          };
        },
      }),
      runDaemonCleanMergeAttemptImpl: async () => {
        cleanMergeInvoked = true;
        return {
          disposition: 'not-taken',
          reason: 'not-eligible',
        };
      },
    }),
  });

  assert.equal(decision.outcome, 'ama-pending');
  assert.equal(decision.amaClosureResult.reason, 'ama-coexistence-operation-timeout');
  assert.equal(decision.amaClosureResult.timedOutOperation, 'live-review-reconcile');
  assert.equal(decision.amaClosureResult.timeoutMs, 10);
  assert.equal(cleanMergeInvoked, false);
  assert.match(warnings.join('\n'), /operation=live-review-reconcile timeout_ms=10/);
});

test('RVCOEX-01: resolveMergeAgentCoexistenceForWatcher does not abort hammer dispatch on operation timeout', async t => {
  const clock = new FakeClock(t, { wall: Date.now() });
  const warnings = [];
  const parentController = new AbortController();
  let sawAbort = false;
  let dispatchStarted;
  const ready = new Promise(resolve => { dispatchStarted = resolve; });
  const pending = resolveMergeAgentCoexistenceForWatcher({
    reviewStateRow: makeReviewRow({
      last_verdict: 'Comment only',
      risk_class: 'low',
      remediation_pending: 0,
      reviewer: 'claude',
      reviewer_head_sha: 'abc123',
      posted_at: new Date(Date.now() - 15 * 60 * 1000).toISOString(),
      review_body: '## Verdict\nComment only\n\n## Blocking Issues\n\n- None.\n\n## Non-blocking Issues\n\n- None.',
    }),
    dispatchJob: {
      repo: 'subject-06',
      prNumber: 53,
      headSha: 'abc123',
      prUpdatedAt: '2026-05-07T12:05:00.000Z',
    },
    candidate: {
      headSha: 'abc123',
      riskClass: 'low',
      prAuthor: 'codex-worker-bot',
      prState: 'open',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' }],
      branchProtection: { requiredContexts: [] },
      isDraft: false,
      prUpdatedAt: '2026-05-07T12:05:00.000Z',
    },
    labelNames: [],
    mergeAgentRequestEvent: null,
    repoPath: 'subject-06',
    prNumber: 53,
    currentRevisionRef: 'abc123',
    logger: { log() {}, warn: (m) => warnings.push(String(m)), error() {} },
    signal: parentController.signal,
    operationTimeoutMs: 10,
    operationTracker: {},
    maybeDispatchAmaClosureForImpl: (args) => maybeDispatchAmaClosureFor({
      ...args,
      fetchLatestHeadReviewBodiesImpl: async () => [
        '## Verdict\nComment only\n\n## Blocking Issues\n\n- None.\n\n## Non-blocking Issues\n\n- None.',
      ],
      loadConfigImpl: () => ({
        getMergeAuthorityConfig() {
          return {
            enabled: true,
            eligibility: {
              riskClasses: ['low', 'medium', 'high', 'critical'],
              highRiskRequiresTwoKey: false,
            },
            branchProtection: { required: false },
          };
        },
      }),
      runDaemonCleanMergeAttemptImpl: async () => ({
        disposition: 'not-taken',
        reason: 'not-eligible',
        liveGate: { candidateHead: 'abc123', prState: 'OPEN', mergeable: 'MERGEABLE',
          requiredChecks: [{ name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' }] },
      }),
      resolveReviewCycleExhaustionImpl: () => ({
        reviewCycleExhausted: true,
        ledgerRiskClass: 'low',
        completedRemediationRevisionRefs: ['abc123'],
      }),
      maybeDispatchAmaCloserImpl: ({ signal }) => new Promise((resolve, reject) => {
        dispatchStarted();
        signal.addEventListener('abort', () => {
          sawAbort = true;
          reject(signal.reason);
        }, { once: true });
        setTimeout(() => resolve({ dispatched: true, launchRequestId: 'lrq-ham' }), 25);
      }),
    }),
  });

  await ready;
  await clock.advance(25);
  const decision = await pending;
  assert.equal(sawAbort, false, 'HAM dispatch must outlive the short coexistence operation timeout');
  assert.equal(decision.outcome, 'ama-dispatched');
  assert.equal(decision.amaClosureResult.dispatched, true);
  assert.equal(decision.amaClosureResult.launchRequestId, 'lrq-ham');
  assert.doesNotMatch(warnings.join('\n'), /operation=ama-hammer-dispatch timeout_ms=10/);
});

test('BUG-1: resolveMergeAgentCoexistenceForWatcher drops ownership for an already-merged PR without invoking the AMA closer', async () => {
  let amaClosureInvoked = false;
  const decision = await resolveMergeAgentCoexistenceForWatcher({
    reviewStateRow: makeReviewRow(),
    dispatchJob: {
      repo: 'laceyenterprises/adversarial-review',
      prNumber: 639,
      headSha: 'abc123',
      prUpdatedAt: '2026-05-07T12:05:00.000Z',
    },
    candidate: {
      headSha: 'abc123',
      prState: 'merged',
      merged: true,
      mergeStateStatus: 'CLEAN',
      prUpdatedAt: '2026-05-07T12:05:00.000Z',
    },
    labelNames: [],
    mergeAgentRequestEvent: null,
    repoPath: 'laceyenterprises/adversarial-review',
    prNumber: 639,
    currentRevisionRef: 'abc123',
    logger: { log() {}, warn() {}, error() {} },
    // The guard must short-circuit BEFORE the closer runs; if this impl is
    // called, the merged PR would flow into the daemon clean-merge attempt,
    // fail closed, and retain ownership every tick (the original BUG-1).
    maybeDispatchAmaClosureForImpl: async () => {
      amaClosureInvoked = true;
      return { amaEnabled: true, dispatched: false, skipMergeAgent: true, reason: 'daemon-failed-closed' };
    },
  });

  assert.equal(decision.outcome, 'pr-terminal');
  assert.equal(decision.terminalReason, 'merged');
  assert.equal(amaClosureInvoked, false, 'AMA closer must not run for a terminal PR');
});

test('live closed PRs cannot spawn recovery automation', async () => {
  let amaClosureInvoked = false;
  const decision = await resolveMergeAgentCoexistenceForWatcher({
    reviewStateRow: makeReviewRow(),
    dispatchJob: {
      repo: 'laceyenterprises/adversarial-review',
      prNumber: 640,
      headSha: 'abc123',
      prUpdatedAt: '2026-05-07T12:05:00.000Z',
    },
    candidate: {
      headSha: 'abc123',
      prState: 'closed',
      merged: false,
      prUpdatedAt: '2026-05-07T12:05:00.000Z',
    },
    labelNames: [],
    mergeAgentRequestEvent: null,
    repoPath: 'laceyenterprises/adversarial-review',
    prNumber: 640,
    currentRevisionRef: 'abc123',
    logger: { log() {}, warn() {}, error() {} },
    // A closed PR is intentionally NOT short-circuited: it can reopen, so it
    // stays on its existing eligibility path (the closer still runs).
    maybeDispatchAmaClosureForImpl: async () => {
      amaClosureInvoked = true;
      return { amaEnabled: true, dispatched: false, skipMergeAgent: true, reason: 'not-eligible' };
    },
  });

  assert.equal(decision.outcome, 'pr-terminal');
  assert.equal(amaClosureInvoked, false, 'the live closed state prevents dispatch this tick');
});

test('resolveMergeAgentCoexistenceForWatcher retains follow-up findings ownership with its named reason', async (t) => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'ama-finding-recovery-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const decision = await resolveMergeAgentCoexistenceForWatcher({
    rootDir,
    reviewStateRow: makeReviewRow(),
    dispatchJob: {
      repo: 'laceyenterprises/adversarial-review',
      prNumber: 53,
      headSha: 'abc123',
      prUpdatedAt: '2026-05-07T12:05:00.000Z',
    },
    candidate: {
      headSha: 'abc123',
      mergeStateStatus: 'CLEAN',
      prUpdatedAt: '2026-05-07T12:05:00.000Z',
    },
    labelNames: [],
    mergeAgentRequestEvent: null,
    repoPath: 'laceyenterprises/adversarial-review',
    prNumber: 53,
    currentRevisionRef: 'abc123',
    logger: { log() {}, warn() {}, error() {} },
    maybeDispatchAmaClosureForImpl: async () => ({
      amaEnabled: true,
      dispatched: false,
      reason: 'not-eligible',
      namedReason: 'not-eligible:blocking-findings-present',
      reasons: ['blocking-findings-present'],
    }),
  });

  assert.equal(decision.outcome, 'ama-pending');
  assert.equal(decision.recovery, undefined, 'diagnostic findings do not select a successor');
  assert.equal(decision.amaClosureResult.namedReason, 'not-eligible:blocking-findings-present');
});

test('HOM-04 inline final hammer predicate is flag-gated and requires exhausted Request-changes rereview', () => {
  const requestChangesResult = {
    ok: true,
    reviewBody: '## Verdict\n\nRequest changes\n\n## Blocking issues\n\n- Still blocked\n',
  };

  assert.equal(shouldInlineFinalHammerAfterReview({
    handoffFinalToHammerEnabled: false,
    passKind: 'rereview',
    result: requestChangesResult,
    completedRemediationRounds: 2,
    maxRemediationRounds: 2,
  }), false);
  assert.equal(shouldInlineFinalHammerAfterReview({
    handoffFinalToHammerEnabled: true,
    passKind: 'first-pass',
    result: requestChangesResult,
    completedRemediationRounds: 2,
    maxRemediationRounds: 2,
  }), false);
  assert.equal(shouldInlineFinalHammerAfterReview({
    handoffFinalToHammerEnabled: true,
    passKind: 'rereview',
    result: { ok: true, reviewBody: '## Verdict\n\nComment only\n' },
    completedRemediationRounds: 2,
    maxRemediationRounds: 2,
  }), false);
  assert.equal(shouldInlineFinalHammerAfterReview({
    handoffFinalToHammerEnabled: true,
    passKind: 'rereview',
    result: requestChangesResult,
    completedRemediationRounds: 1,
    maxRemediationRounds: 2,
  }), false);
  assert.equal(shouldInlineFinalHammerAfterReview({
    handoffFinalToHammerEnabled: true,
    passKind: 'rereview',
    result: requestChangesResult,
    completedRemediationRounds: 2,
    maxRemediationRounds: 2,
  }), true);
});

test('HOM-04 inline final hammer predicate safely ignores reviews without a verdict', () => {
  assert.equal(shouldInlineFinalHammerAfterReview({
    handoffFinalToHammerEnabled: true,
    passKind: 'rereview',
    result: { ok: true, reviewBody: '## Summary\n\nNo verdict section here.\n' },
    completedRemediationRounds: 2,
    maxRemediationRounds: 2,
  }), false);
});

test('watcher review-verdict compatibility module exports normalizeReviewVerdict', () => {
  assert.equal(typeof normalizeReviewVerdictCompat, 'function');
  assert.equal(normalizeReviewVerdictCompat('Request changes'), 'request-changes');
});

test('HOM-04 final_to_hammer=false leaves same-poll final Request-changes path unchanged', async () => {
  let called = false;
  const result = await maybeInlineFinalHammerAfterReview({
    rootDir: '/tmp/hom-04-off',
    repoPath: 'acme/repo',
    prNumber: 77,
    result: {
      ok: true,
      reviewBody: '## Verdict\n\nRequest changes\n\n## Blocking issues\n\n- Still blocked\n',
    },
    passKind: 'rereview',
    completedRemediationRounds: 2,
    maxRemediationRounds: 2,
    handoffFinalToHammerEnabled: false,
    getReviewRowImpl: () => {
      throw new Error('must not read posted row when flag is off');
    },
    handlePostedReviewRowImpl: async () => {
      called = true;
    },
  });

  assert.equal(result.handled, false);
  assert.equal(called, false);
});

test('HOM-04 exhausted final rereview calls posted-review AMA route inline before its deadline', async t => {
  const clock = new FakeClock(t, { wall: Date.now() });
  const calls = [];
  const telemetry = [];
  const result = await maybeInlineFinalHammerAfterReview({
    rootDir: '/tmp/hom-04-on',
    repoPath: 'acme/repo',
    prNumber: 78,
    result: {
      ok: true,
      reviewBody: '## Verdict\n\nRequest changes\n\n## Blocking issues\n\n- Still blocked\n',
    },
    passKind: 'rereview',
    completedRemediationRounds: 2,
    maxRemediationRounds: 2,
    subjectRef: {
      domainId: 'code-pr',
      subjectExternalId: 'acme/repo#78',
      revisionRef: 'reviewed-head-78',
    },
    currentRevisionRef: 'reviewed-head-78',
    labelNames: ['risk:low'],
    handoffFinalToHammerEnabled: true,
    getReviewRowImpl: (repo, prNumber) => ({
      repo,
      pr_number: prNumber,
      review_status: 'posted',
      reviewer_head_sha: 'reviewed-head-78',
      review_body: '## Verdict\n\nRequest changes\n\n## Blocking issues\n\n- Still blocked\n',
    }),
    projectGateStatusSafe: async () => {},
    handlePostedReviewRowImpl: async (payload) => {
      calls.push(payload);
      return { dispatched: true, dispatchReason: 'exhausted-final-hammer' };
    },
    recordHandoffEventImpl: (event) => {
      telemetry.push(event);
      return { row: event };
    },
    logger: { log() {}, warn() {}, error() {} },
  });

  assert.equal(result.handled, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].repoPath, 'acme/repo');
  assert.equal(calls[0].existing.reviewer_head_sha, 'reviewed-head-78');
  assert.equal(telemetry.length, 2);
  assert.equal(telemetry[0].event, HANDOFF_EVENTS.fired);
  assert.equal(telemetry[1].event, HANDOFF_EVENTS.latency);
  assert.equal(telemetry[0].at, telemetry[1].at);
  assert.equal(clock.monotonic(), 0, 'inline dispatch needs no timer advancement');
});

test('HOM-04 inline final hammer handoff failure is retryable on later posted-review polls', async () => {
  const errors = [];
  const result = await maybeInlineFinalHammerAfterReview({
    rootDir: '/tmp/hom-04-retryable',
    repoPath: 'acme/repo',
    prNumber: 79,
    result: {
      ok: true,
      reviewBody: '## Verdict\n\nRequest changes\n\n## Blocking issues\n\n- Still blocked\n',
    },
    passKind: 'rereview',
    completedRemediationRounds: 2,
    maxRemediationRounds: 2,
    subjectRef: {
      domainId: 'code-pr',
      subjectExternalId: 'acme/repo#79',
      revisionRef: 'reviewed-head-79',
    },
    currentRevisionRef: 'reviewed-head-79',
    handoffFinalToHammerEnabled: true,
    getReviewRowImpl: (repo, prNumber) => ({
      repo,
      pr_number: prNumber,
      review_status: 'posted',
      reviewer_head_sha: 'reviewed-head-79',
      review_body: '## Verdict\n\nRequest changes\n\n## Blocking issues\n\n- Still blocked\n',
    }),
    handlePostedReviewRowImpl: async () => {
      throw new Error('transient gh failure');
    },
    logger: {
      log() {},
      warn() {},
      error(message) {
        errors.push(String(message));
      },
    },
  });

  assert.equal(result.handled, false);
  assert.equal(result.reason, 'inline-final-hammer-failed');
  assert.match(errors.join('\n'), /posted-review recovery will retry on a later poll/);
});

test('Primary failed (reaped, quota class) + gemini fallback Comment only -> gate = success via fallback', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      review_status: 'failed',
      failure_class: 'quota-exhausted',
      reviewer_model: 'codex',
      failed_at: new Date().toISOString(),
    }),
    headSha: 'head-sha',
    settledReview: { verdict: 'comment-only', reviewedHeadSha: 'head-sha' }
  });
  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'settled-success-fallback');
});

test('Primary skipped (QRT-02N quota) + gemini fallback Comment only -> gate = success via fallback', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      review_status: 'skipped',
      failure_class: 'quota-exhausted',
      reviewer_model: 'codex',
    }),
    headSha: 'head-sha',
    settledReview: { verdict: 'comment-only', reviewedHeadSha: 'head-sha' }
  });
  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'settled-success-fallback');
});

test('Primary quota-capped + gemini fallback Approved -> gate = success via fallback', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      review_status: 'skipped',
      failure_class: 'quota-exhausted',
      reviewer_model: 'codex',
    }),
    headSha: 'head-sha',
    settledReview: { verdict: 'approved', reviewedHeadSha: 'head-sha' }
  });
  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'settled-success-fallback');
});

test('Primary quota-capped stale row + current-head gemini fallback Comment only -> gate = success via fallback', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      review_status: 'skipped',
      failure_class: 'quota-exhausted',
      reviewer_model: 'codex',
      reviewer_head_sha: 'old-primary-head',
    }),
    headSha: 'current-head',
    settledReview: { verdict: 'comment-only', reviewedHeadSha: 'current-head' },
  });
  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'settled-success-fallback');
});

test('Primary quota-capped stale row without current-head fallback proof stays stale', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      review_status: 'skipped',
      failure_class: 'quota-exhausted',
      reviewer_model: 'codex',
      reviewer_head_sha: 'old-primary-head',
    }),
    headSha: 'current-head',
    settledReview: { verdict: 'comment-only', reviewedHeadSha: 'old-primary-head' },
  });
  assert.equal(decision.state, 'pending');
  assert.equal(decision.reason, 'stale-review-head');
});

test('Primary quota-capped + gemini fallback Request changes -> gate = failure/blocked via fallback verdict', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      review_status: 'skipped',
      failure_class: 'quota-exhausted',
      reviewer_model: 'codex',
    }),
    headSha: 'head-sha',
    settledReview: { verdict: 'request-changes', reviewedHeadSha: 'head-sha' }
  });
  assert.equal(decision.state, 'failure');
  assert.equal(decision.reason, 'blocking-review');
});

test('Both primary and fallback unsettled -> gate stays blocked', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      review_status: 'skipped',
      failure_class: 'quota-exhausted',
      reviewer_model: 'codex',
    }),
    headSha: 'head-sha',
    settledReview: { verdict: '' }
  });
  assert.equal(decision.state, 'pending');
  assert.equal(decision.reason, 'awaiting-fallback');
});

test('Primary quota-capped current row ignores fallback verdict without head proof', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      review_status: 'skipped',
      failure_class: 'quota-exhausted',
      reviewer_model: 'codex',
      reviewer_head_sha: 'head-sha',
    }),
    headSha: 'head-sha',
    settledReview: { verdict: 'comment-only' },
  });
  assert.equal(decision.state, 'pending');
  assert.equal(decision.reason, 'awaiting-fallback');
});

test('Primary quota-capped current row ignores fallback verdict from another head', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      review_status: 'skipped',
      failure_class: 'quota-exhausted',
      reviewer_model: 'codex',
      reviewer_head_sha: 'head-sha',
    }),
    headSha: 'head-sha',
    settledReview: { verdict: 'comment-only', reviewedHeadSha: 'other-head' },
  });
  assert.equal(decision.state, 'pending');
  assert.equal(decision.reason, 'awaiting-fallback');
});

test('Primary failed for a non-quota reason -> existing behavior preserved', () => {
  const decision = pickAdversarialGateStatus({
    reviewRow: makeReviewRow({
      review_status: 'failed',
      failure_class: 'reviewer-timeout',
      reviewer_model: 'codex',
    }),
    headSha: 'head-sha',
    settledReview: { verdict: 'request-changes' }
  });
  // Non-quota failure preserves existing behavior which is 'success' (operator decides)
  assert.equal(decision.state, 'success');
  assert.equal(decision.reason, 'reviewer-timeout');
});

test('projectAdversarialGateStatus adopts a settled fallback verdict for quota-capped primary rows', async () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-gate-quota-fallback-'));
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 973;
    const headSha = 'quota-fallback-head';
    const completedDir = path.join(rootDir, 'data', 'follow-up-jobs', 'completed');
    mkdirSync(completedDir, { recursive: true });
    writeFileSync(
      path.join(completedDir, `${followUpJobFilePrefix(repo, prNumber)}quota-fallback.json`),
      `${JSON.stringify({
        jobId: 'job-quota-fallback',
        repo,
        prNumber,
        revisionRef: headSha,
        status: 'completed',
        reviewerModel: 'gemini',
        fallbackReason: 'primary-reviewer-quota-capped',
        createdAt: '2026-09-08T20:00:00.000Z',
        completedAt: '2026-09-08T20:01:00.000Z',
        reviewBody: '## Summary\nFallback review is clean.\n\n## Verdict\nComment only\n',
        remediationPlan: {
          currentRound: 1,
          maxRounds: 3,
        },
        reReview: {
          requested: false,
        },
      }, null, 2)}\n`
    );

    const result = await projectAdversarialGateStatus(rootDir, {
      repo,
      prNumber,
      headSha,
      reviewRow: makeReviewRow({
        repo,
        pr_number: prNumber,
        review_status: 'skipped',
        failure_class: 'quota-exhausted',
        reviewer_model: 'codex',
        reviewer_head_sha: 'stale-primary-head',
      }),
      env: {
        PATH: '/usr/bin:/bin',
        HOME: '/tmp/test-home',
        GITHUB_TOKEN: 'token-123',
      },
      gateProvider: {
        providerId: 'fixture-gate',
        gate: async (_subject, _revisionRef, decision) => ({
          gated: true,
          decision,
        }),
      },
    });

    assert.equal(result.snapshot.settledReview.verdict, 'comment-only');
    assert.equal(result.snapshot.settledReview.reviewedHeadSha, headSha);
    assert.equal(result.decision.state, 'success');
    assert.equal(result.decision.reason, 'settled-success-fallback');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

for (const terminalStatus of ['failed', 'stopped']) {
  test(`projectAdversarialGateStatus ignores ${terminalStatus} fallback-shaped jobs for quota-capped primary rows`, async () => {
    const rootDir = mkdtempSync(path.join(tmpdir(), `adversarial-gate-quota-${terminalStatus}-fallback-`));
    try {
      const repo = 'laceyenterprises/adversarial-review';
      const prNumber = 973;
      const headSha = `quota-${terminalStatus}-head`;
      const jobDir = path.join(rootDir, 'data', 'follow-up-jobs', terminalStatus);
      mkdirSync(jobDir, { recursive: true });
      writeFileSync(
        path.join(jobDir, `job-quota-${terminalStatus}.json`),
        `${JSON.stringify({
          jobId: `job-quota-${terminalStatus}`,
          repo,
          prNumber,
          revisionRef: headSha,
          status: terminalStatus,
          reviewerModel: 'gemini',
          fallbackReason: 'primary-reviewer-quota-capped',
          createdAt: '2026-09-08T20:00:00.000Z',
          [`${terminalStatus}At`]: '2026-09-08T20:01:00.000Z',
          reviewBody: '## Summary\nFallback review is clean.\n\n## Verdict\nComment only\n',
          reReview: {
            requested: false,
          },
        }, null, 2)}\n`
      );

      const result = await projectAdversarialGateStatus(rootDir, {
        repo,
        prNumber,
        headSha,
        reviewRow: makeReviewRow({
          repo,
          pr_number: prNumber,
          review_status: 'skipped',
          failure_class: 'quota-exhausted',
          reviewer_model: 'codex',
          reviewer_head_sha: headSha,
        }),
        env: {
          PATH: '/usr/bin:/bin',
          HOME: '/tmp/test-home',
          GITHUB_TOKEN: 'token-123',
        },
        gateProvider: {
          providerId: 'fixture-gate',
          gate: async (_subject, _revisionRef, decision) => ({
            gated: true,
            decision,
          }),
        },
      });

      assert.equal(result.snapshot.settledReview.verdict, '');
      assert.equal(result.decision.state, 'pending');
      assert.equal(result.decision.reason, 'awaiting-fallback');
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
    }
  });
}

test('projectAdversarialGateStatus ignores completed non-Gemini follow-up jobs for quota-capped primary rows', async () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-gate-quota-non-gemini-fallback-'));
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 973;
    const headSha = 'quota-non-gemini-head';
    const completedDir = path.join(rootDir, 'data', 'follow-up-jobs', 'completed');
    mkdirSync(completedDir, { recursive: true });
    writeFileSync(
      path.join(completedDir, 'job-quota-non-gemini.json'),
      `${JSON.stringify({
        jobId: 'job-quota-non-gemini',
        repo,
        prNumber,
        revisionRef: headSha,
        status: 'completed',
        reviewerModel: 'codex',
        fallbackReason: 'primary-reviewer-quota-capped',
        createdAt: '2026-09-08T20:00:00.000Z',
        completedAt: '2026-09-08T20:01:00.000Z',
        reviewBody: '## Summary\nCodex follow-up is clean.\n\n## Verdict\nComment only\n',
        reReview: {
          requested: false,
        },
      }, null, 2)}\n`
    );

    const result = await projectAdversarialGateStatus(rootDir, {
      repo,
      prNumber,
      headSha,
      reviewRow: makeReviewRow({
        repo,
        pr_number: prNumber,
        review_status: 'skipped',
        failure_class: 'quota-exhausted',
        reviewer_model: 'codex',
        reviewer_head_sha: headSha,
      }),
      env: {
        PATH: '/usr/bin:/bin',
        HOME: '/tmp/test-home',
        GITHUB_TOKEN: 'token-123',
      },
      gateProvider: {
        providerId: 'fixture-gate',
        gate: async (_subject, _revisionRef, decision) => ({
          gated: true,
          decision,
        }),
      },
    });

    assert.equal(result.snapshot.settledReview.verdict, '');
    assert.equal(result.decision.state, 'pending');
    assert.equal(result.decision.reason, 'awaiting-fallback');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('projectAdversarialGateStatus ignores completed Gemini follow-up jobs without quota fallback provenance', async () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-gate-quota-non-fallback-'));
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 973;
    const headSha = 'quota-non-fallback-head';
    const completedDir = path.join(rootDir, 'data', 'follow-up-jobs', 'completed');
    mkdirSync(completedDir, { recursive: true });
    writeFileSync(
      path.join(completedDir, 'job-quota-non-fallback.json'),
      `${JSON.stringify({
        jobId: 'job-quota-non-fallback',
        repo,
        prNumber,
        revisionRef: headSha,
        status: 'completed',
        reviewerModel: 'gemini',
        fallbackReason: 'manual-follow-up',
        createdAt: '2026-09-08T20:00:00.000Z',
        completedAt: '2026-09-08T20:01:00.000Z',
        reviewBody: '## Summary\nGemini follow-up is clean.\n\n## Verdict\nComment only\n',
        reReview: {
          requested: false,
        },
      }, null, 2)}\n`
    );

    const result = await projectAdversarialGateStatus(rootDir, {
      repo,
      prNumber,
      headSha,
      reviewRow: makeReviewRow({
        repo,
        pr_number: prNumber,
        review_status: 'skipped',
        failure_class: 'quota-exhausted',
        reviewer_model: 'codex',
        reviewer_head_sha: headSha,
      }),
      env: {
        PATH: '/usr/bin:/bin',
        HOME: '/tmp/test-home',
        GITHUB_TOKEN: 'token-123',
      },
      gateProvider: {
        providerId: 'fixture-gate',
        gate: async (_subject, _revisionRef, decision) => ({
          gated: true,
          decision,
        }),
      },
    });

    assert.equal(result.snapshot.settledReview.verdict, '');
    assert.equal(result.decision.state, 'pending');
    assert.equal(result.decision.reason, 'awaiting-fallback');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});
