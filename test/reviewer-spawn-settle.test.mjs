import './helpers/load-aware-timeout-fixture.mjs';
import './helpers/dispatch-files-preload.mjs';
import {spawnReviewer} from './helpers/reviewer-quota-fixture.mjs';
import './helpers/worker-observation-fixture.mjs';
import { openReviewStateDb, ensureReviewStateSchema } from '../src/review-state.mjs';
import { prepareReleaseReviewerClaim } from '../src/review-state-statements.mjs';
import { settleReviewerAttempt, spawnReviewer as productionSpawnReviewer,
  readReviewerQuotaDecision } from '../src/reviewer-spawn-settle.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { truncateCodePoints } from '../src/reviewer-spawn-settle.mjs';
import { activeReviewerSpawns } from '../src/reviewer-session-registry.mjs';
import {
  beginReviewerPass,
  completeReviewerPass,
  readBestReviewerEvidenceTokenUsage,
} from '../src/reviewer-pass-tokens.mjs';
import { createSessionLedgerDb } from './helpers/session-ledger-fixtures.mjs';

function currentHead(headRefOid) {
  return async () => ({ state: 'open', mergedAt: null, closedAt: null, headRefOid });
}

for (const code of ['available', 'SQLITE_BUSY', 'SQLITE_LOCKED', 'TYPE_ERROR']) {
  test(`reviewer runtime retains range context when available and tolerates read failures (${code})`, async t => {
    const rootDir = mkdtempSync(path.join(tmpdir(), 'spawn-tenure-range-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const requests = [];
    let reads = 0;
    const result = await spawnReviewer({
      rootDir, repo: 'example/project', prNumber: 7, reviewerModel: 'gemini',
      reviewerHeadSha: 'b'.repeat(40), reviewerSessionUuid: `tenure-range-${code}`,
      readReviewerQuotaDecisionImpl: async () => ({ available: true, state: 'fixture', provider: 'google' }),
      readTenureReviewRangeImpl: () => {
        reads++;
        if (code === 'available') return { previousHead: 'a'.repeat(40), headSha: 'b'.repeat(40) };
        throw code === 'TYPE_ERROR' ? new TypeError('invalid rootDir')
          : Object.assign(new Error('database is locked'), { code });
      },
      reviewerRuntimeAdapterOverride: {
        async spawnReviewer(request) {
          requests.push(request);
          return { ok: true, reviewBody: 'fixture review', reviewBodyDelivery: 'adapter' };
        },
      },
      beginReviewerPassImpl() {}, completeReviewerPassImpl() {},
      readBestReviewerEvidenceTokenUsageImpl: async () => null,
    });
    assert.equal(reads, 1);
    assert.equal(result.ok, true);
    assert.equal(requests.length, 1);
    if (code === 'available') assert.ok(requests[0].prompt.includes(`Remediation range: ${'a'.repeat(40)}..${'b'.repeat(40)}`));
    else assert.equal(requests[0].prompt, '');
    assert.equal(requests[0].subjectContext.reviewerHeadSha, 'b'.repeat(40));
  });
}

test('caller-post inconsistency gets one same-head reconciliation and stays blocking on repetition', async t => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'spawn-verdict-reconcile-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const head = 'a'.repeat(40), requests = [], posted = [];
  const body = '## Summary\nSynthetic review.\n\n## Blocking issues\n- None.\n\n## Non-blocking issues\n- None.\n\n## Suggested fixes\n- None.\n\n## Verdict\nTwo blocking issues remain: lost writes and a broken command.\n\nComment only';
  const options = {
    rootDir, repo: 'example/project', prNumber: 7, reviewerModel: 'gemini',
    reviewerHeadSha: head, reviewAttemptNumber: 1, reviewDbAttemptNumber: 1,
    passKind: 'first-pass', reviewerSessionUuid: 'synthetic-verdict-review',
    readReviewerQuotaDecisionImpl: async () => ({ available: true, state: 'fixture', provider: 'google' }),
    reviewerRuntimeAdapterOverride: {
      async spawnReviewer(request) {
        requests.push(request);
        return { ok: true, verdict: 'comment-only', reviewBody: body, reviewBodyDelivery: 'caller-post' };
      },
    },
    postGitHubReviewWithCaptureImpl: async payload => posted.push(payload),
    fetchPullRequestHeadAndStateImpl: currentHead(head),
  };
  const result = await spawnReviewer(options);
  assert.equal(result.ok, true);
  assert.equal(result.verdict, 'request-changes');
  assert.equal(requests.length, 2);
  assert.equal(requests[0].subjectContext.reviewerHeadSha, requests[1].subjectContext.reviewerHeadSha);
  assert.match(requests[1].prompt, /Reconcile them/);
  assert.match(requests[1].sessionUuid, /:verdict-reconcile$/);
  assert.equal(posted.length, 1);
  assert.match(posted[0].reviewBody, /operator attention is required/i);
  await spawnReviewer({ ...options, reviewerSessionUuid: 'synthetic-verdict-review-next',
    reviewAttemptNumber: 2, reviewDbAttemptNumber: 2, passKind: 'rereview' });
  assert.equal(requests.length, 3, 'a later claim cannot replenish the reconciliation budget');
});

test('REVIEWSTALL-01: stalled pass is cancelled and claim requeued without spending budgets', async t => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'stall-settle-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const db = openReviewStateDb(rootDir);
  ensureReviewStateSchema(db);
  db.prepare(`INSERT INTO reviewed_prs (repo, pr_number, reviewed_at, reviewer,
    review_status, reviewer_session_uuid, reviewer_head_sha, review_attempts, infra_auto_recover_attempts)
    VALUES ('fixture-owner/demo', 1, '2026-01-01', 'gemini', 'reviewing', 'fixture-stall', 'current', 2, 3)`).run();
  const passes = [];
  const result = await spawnReviewer({
    rootDir, repo: 'fixture-owner/demo', prNumber: 1, reviewerModel: 'gemini',
    reviewerHeadSha: 'current', reviewerSessionUuid: 'fixture-stall',
    reviewAttemptNumber: 3, maxRemediationRounds: 4,
    readReviewerQuotaDecisionImpl: async () => ({ available: true, state: 'fixture', provider: 'google' }),
    reviewerRuntimeAdapterOverride: {
      async spawnReviewer() { return { ok: false, failureClass: 'reviewer-stalled', error: '[reviewer-stalled] no first output' }; },
    },
    beginReviewerPassImpl() {},
    completeReviewerPassImpl: (_root, pass) => passes.push(pass),
    readBestReviewerEvidenceTokenUsageImpl: async () => null,
    ledgerLookupSleepImpl: async () => {},
    postGitHubReviewWithCaptureImpl: async () => assert.fail('stall cannot post a verdict'),
  });
  assert.equal(passes[0].status, 'cancelled');
  assert.equal(passes[0].metadata.failureClass, 'reviewer-stalled');
  settleReviewerAttempt({
    rootDir, repoPath: 'fixture-owner/demo', prNumber: 1, result,
    reviewerSessionUuid: 'fixture-stall', reviewerModel: 'gemini',
    statements: { releaseReviewerClaim: prepareReleaseReviewerClaim(db) },
    log: { warn() {} },
  });
  const row = db.prepare('SELECT * FROM reviewed_prs WHERE pr_number=1').get();
  assert.equal(row.review_status, 'pending');
  assert.equal(row.reviewer_session_uuid, null);
  assert.equal(row.reviewer, 'gemini', 'existing review owner retained');
  assert.equal(row.review_attempts, 2);
  assert.equal(row.infra_auto_recover_attempts, 3);
});

test('spawnReviewer consumes public quota evidence with either transport root alias', async (t) => {
  const hqRoot = mkdtempSync(path.join(tmpdir(), 'spawn-settle-quota-'));
  t.after(() => rmSync(hqRoot, { recursive: true, force: true }));
  mkdirSync(path.join(hqRoot, 'quota'));
  for (const alias of ['HQ_ROOT', 'AGENT_OS_HQ_ROOT']) {
    for (const state of ['exhausted', 'ok']) {
      writeFileSync(path.join(hqRoot, 'quota', 'anthropic-oauth.status.json'), JSON.stringify({ state }));
      let spawned = false;
      const settled = [];
      const result = await spawnReviewer({
        rootDir: hqRoot,
        repo: 'fixture-owner/demo',
        prNumber: 1,
        reviewerModel: 'claude-code',
        quotaCheckEnv: { [alias]: hqRoot, AGENT_OS_REVIEWER_QUOTA_CHECK_ENABLED: 'true' },
        reviewerHeadSha: 'fixture-head',
        reviewerSessionUuid: `quota-${alias}-${state}`,
        reviewAttemptNumber: 1,
        maxRemediationRounds: 2,
        reviewerRuntimeAdapterOverride: {
          async spawnReviewer() {
            spawned = true;
            return { ok: true, reviewBody: 'fixture review', reviewBodyDelivery: 'adapter' };
          },
        },
        beginReviewerPassImpl() {},
        completeReviewerPassImpl: (_root, payload) => settled.push(payload),
        readBestReviewerEvidenceTokenUsageImpl: async () => null,
        ledgerLookupSleepImpl: async () => {},
      });
      assert.equal(spawned, state === 'ok', `${alias}: ${state}`);
      assert.equal(result.ok, state === 'ok');
      assert.equal(settled[0].status, state === 'ok' ? 'completed' : 'skipped');
      if (state === 'exhausted') {
        assert.equal(result.reason, 'primary-reviewer-quota-capped');
        assert.equal(result.quotaState, 'exhausted');
        assert.equal(result.quotaProvider, 'anthropic');
      }
    }
  }
});

test('src spawnReviewer refuses public exhausted quota without the fixture wrapper', async t => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'direct-quota-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  let reads = 0;
  const result = await productionSpawnReviewer({
    rootDir, repo: 'fixture-owner/demo', prNumber: 1, reviewerModel: 'claude-code', builderTag: 'codex',
    reviewerHeadSha: 'fixture-head', reviewerSessionUuid: 'direct-quota', reviewAttemptNumber: 1,
    quotaCheckEnv: { AGENT_OS_REVIEWER_QUOTA_CHECK_ENABLED: 'true', AGENT_OS_CONFIG_PATH: process.env.AGENT_OS_CONFIG_PATH },
    readReviewerQuotaDecisionImpl: options => readReviewerQuotaDecision({ ...options,
      execFileImpl: async (_command, args) => {
        reads++;
        assert.deepEqual(args, ['fleet', 'quota', 'status', '--json']);
        return { stdout: JSON.stringify({ providerStatuses: [
          { provider: 'anthropic', authPath: 'oauth', state: 'exhausted' },
        ] }) };
      } }),
    reviewerRuntimeAdapterOverride: { spawnReviewer: () => assert.fail('capped reviewer spawned') },
    beginReviewerPassImpl() {}, completeReviewerPassImpl() {},
  });
  assert.equal(reads, 1);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'primary-reviewer-quota-capped');
  assert.equal(result.quotaProvider, 'anthropic');
  assert.equal(result.quotaState, 'exhausted');
});

test('spawnReviewer posts successful adapter-produced review bodies through GitHub capture', async () => {
  const posted = [];
  const spawnRequests = [];
  let spawnedIdentity;
  const result = await spawnReviewer({
    readReviewerQuotaDecisionImpl: async () => ({ available: true, state: 'fixture', provider: 'google' }),
    rootDir: mkdtempSync(path.join(tmpdir(), 'spawn-settle-reviewer-')),
    repo: 'fixture-owner/demo',
    prNumber: 14,
    reviewerModel: 'gemini',
    botTokenEnv: 'GH_GEMINI_REVIEWER_TOKEN',
    linearTicketId: 'FIX-1',
    labels: [],
    builderTag: 'codex',
    reviewerHeadSha: 'abc123',
    reviewAttemptNumber: 1,
    reviewDbAttemptNumber: 3,
    completedRemediationRounds: 0,
    passKind: 'first-pass',
    maxRemediationRounds: 2,
    reviewerSessionUuid: 'spawn-settle-posts-adapter-body',
    reviewerRuntimeAdapterOverride: {
      async spawnReviewer(request) {
        spawnRequests.push(request);
        spawnedIdentity = activeReviewerSpawns.get(request.subjectContext.reviewerSpawnToken).identity;
        return {
          ok: true,
          reviewBody: '## Summary\nLooks good.\n\n## Verdict\nComment only',
          reviewBodyDelivery: 'caller-post',
          reattachToken: 'lrq_spawn_settle_posts_adapter_body',
          spawnedAt: '2026-07-27T03:00:00.000Z',
        };
      },
    },
    postGitHubReviewWithCaptureImpl: async (payload) => {
      posted.push(payload);
    },
    fetchPullRequestHeadAndStateImpl: currentHead('abc123'),
  });

  assert.equal(result.ok, true);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].repo, 'fixture-owner/demo');
  assert.equal(posted[0].prNumber, 14);
  assert.equal(posted[0].attemptNumber, 3);
  assert.equal(posted[0].reviewerModel, 'gemini');
  assert.equal(posted[0].reviewerHeadSha, 'abc123');
  assert.equal(posted[0].botTokenEnv, 'GH_GEMINI_REVIEWER_TOKEN');
  assert.equal(posted[0].passKind, 'first-pass');
  assert.equal(typeof spawnedIdentity, 'string');
  assert.equal(posted[0].reviewerIdentity, spawnedIdentity);
  assert.match(posted[0].reviewBody, /^## Verdict\nComment only/m);
  assert.equal(spawnRequests[0]?.subjectContext?.reviewDbAttemptNumber, 3);
  assert.equal(spawnRequests[0]?.subjectContext?.passKind, 'first-pass');
});

test('a caller-post custody hold reuses the exact-head body on the next claim', async t => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'spawn-settle-custody-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const head = 'b'.repeat(40);
  const reviewBody = '## Summary\nLooks good.\n\n## Verdict\nComment only';
  const runModel = t.mock.fn(async () => ({ ok: true, reviewBody, reviewBodyDelivery: 'caller-post' }));
  let attempts = 0;
  const post = t.mock.fn(async ({ onBeforeReviewWrite, reviewBody: body }) => {
    assert.equal(body.trim(), reviewBody);
    if (++attempts === 1) throw Object.assign(new Error('policy held'), { code: 'FACTORY_CUSTODY_HELD' });
    onBeforeReviewWrite();
  });
  const options = {
    rootDir, repo: 'fixture-owner/demo', prNumber: 14, reviewerModel: 'gemini',
    botTokenEnv: 'GH_GEMINI_REVIEWER_TOKEN', labels: [], builderTag: 'codex',
    reviewerHeadSha: head, reviewAttemptNumber: 1, passKind: 'first-pass',
    completedRemediationRounds: 0, maxRemediationRounds: 2,
    reviewerRuntimeAdapterOverride: { spawnReviewer: runModel },
    postGitHubReviewWithCaptureImpl: post, fetchPullRequestHeadAndStateImpl: currentHead(head),
  };
  const held = await spawnReviewer({ ...options, reviewDbAttemptNumber: 1, reviewerSessionUuid: 'custody-first' });
  assert.equal(held.failureClass, 'factory-custody-held');
  const delivered = await spawnReviewer({ ...options, reviewDbAttemptNumber: 2, reviewerSessionUuid: 'custody-retry' });
  assert.equal(delivered.ok, true);
  assert.equal(runModel.mock.callCount(), 1);
  assert.equal(post.mock.callCount(), 2);
});

test('spawnReviewer settles the verdict from the grounded caller-post body', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'spawn-settle-grounding-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const head = 'a'.repeat(40);
  const posted = [];
  const result = await spawnReviewer({
    readReviewerQuotaDecisionImpl: async () => ({ available: true, state: 'fixture', provider: 'google' }),
    rootDir: root, repo: 'fixture-owner/demo', prNumber: 14, reviewerModel: 'gemini',
    reviewerHeadSha: head, reviewAttemptNumber: 1, reviewDbAttemptNumber: 1,
    passKind: 'first-pass', reviewerSessionUuid: 'spawn-settle-grounded-verdict',
    reviewerRuntimeAdapterOverride: {
      async spawnReviewer() {
        return { ok: true, verdict: 'request-changes', reviewBodyDelivery: 'caller-post',
          reviewBody: '## Blocking issues\n- **Unsupported claim**\n  - **Problem:** A concern.\n\n## Verdict\nRequest changes' };
      },
    },
    postGitHubReviewWithCaptureImpl: async payload => posted.push(payload),
    fetchPullRequestHeadAndStateImpl: currentHead(head),
  });
  assert.equal(result.ok, true);
  assert.equal(result.verdict, 'comment-only');
  assert.equal(posted.length, 1);
  assert.equal(result.reviewBody, posted[0].reviewBody);
  assert.match(posted[0].reviewBody, /## Verdict\nComment only/);
  assert.match(posted[0].reviewBody, /Evidence downgrade:/);
});

test('spawnReviewer does not fail a posted pass when post-operation callback throws', async () => {
  const settled = [];
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (message) => warnings.push(String(message));
  try {
    const result = await spawnReviewer({
      readReviewerQuotaDecisionImpl: async () => ({ available: true, state: 'fixture', provider: 'google' }),
      rootDir: mkdtempSync(path.join(tmpdir(), 'spawn-settle-reviewer-')),
      repo: 'fixture-owner/demo',
      prNumber: 15,
      reviewerModel: 'gemini',
      botTokenEnv: 'GH_GEMINI_REVIEWER_TOKEN',
      linearTicketId: 'FIX-1',
      labels: [],
      builderTag: 'codex',
      reviewerHeadSha: 'abc123',
      reviewAttemptNumber: 1,
      reviewDbAttemptNumber: 4,
      completedRemediationRounds: 0,
      passKind: 'first-pass',
      maxRemediationRounds: 2,
      reviewerSessionUuid: 'spawn-settle-callback-throws',
      reviewerRuntimeAdapterOverride: {
        async spawnReviewer() {
          return {
            ok: true,
            reviewBody: '## Summary\nLooks good.\n\n## Verdict\nComment only',
            reviewBodyDelivery: 'caller-post',
            spawnedAt: '2026-07-27T03:00:00.000Z',
          };
        },
      },
      postGitHubReviewWithCaptureImpl: async () => {},
      fetchPullRequestHeadAndStateImpl: currentHead('abc123'),
      onPostOperationSettled: () => {
        throw new Error('database is locked');
      },
      completeReviewerPassImpl: (_root, payload) => settled.push(payload),
    });

    assert.equal(result.ok, true);
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(settled.length, 1);
  assert.equal(settled[0].status, 'completed');
  assert.match(warnings[0] || '', /post-operation settlement callback failed/);
});

test('failure diagnostics truncation does not leave a dangling surrogate', () => {
  const text = `${'a'.repeat(11999)}😀tail`;
  const truncated = truncateCodePoints(text, 12000);

  assert.equal(Array.from(truncated).length, 12000);
  assert.equal(truncated.endsWith('😀'), true);
  assert.equal(/[\uD800-\uDBFF]$/.test(truncated), false);
});

test('spawnReviewer discards adapter review body when current PR head moved before post', async () => {
  const posted = [];
  const result = await spawnReviewer({
    readReviewerQuotaDecisionImpl: async () => ({ available: true, state: 'fixture', provider: 'google' }),
    rootDir: mkdtempSync(path.join(tmpdir(), 'spawn-settle-reviewer-')),
    repo: 'fixture-owner/demo',
    prNumber: 140,
    reviewerModel: 'gemini',
    botTokenEnv: 'GH_GEMINI_REVIEWER_TOKEN',
    linearTicketId: 'FIX-1',
    labels: [],
    builderTag: 'codex',
    reviewerHeadSha: 'old-head',
    reviewAttemptNumber: 1,
    reviewDbAttemptNumber: 5,
    completedRemediationRounds: 0,
    passKind: 'first-pass',
    maxRemediationRounds: 2,
    reviewerSessionUuid: 'spawn-settle-stale-head',
    reviewerRuntimeAdapterOverride: {
      async spawnReviewer() {
        return {
          ok: true,
          reviewBody: '## Summary\nStale finding.\n\n## Verdict\nRequest changes',
          reviewBodyDelivery: 'caller-post',
          spawnedAt: '2026-07-27T03:00:00.000Z',
        };
      },
    },
    postGitHubReviewWithCaptureImpl: async (payload) => {
      posted.push(payload);
    },
    fetchPullRequestHeadAndStateImpl: currentHead('new-head'),
  });

  assert.equal(result.ok, false);
  assert.equal(result.failureClass, 'stale-review-head');
  assert.deepEqual(posted, []);
  assert.match(result.error, /targeted stale head old-head; current head is new-head/);
});

test('spawnReviewer retries transient freshness probes before discarding stale adapter output', async () => {
  const posted = [];
  const sleeps = [];
  let fetchAttempts = 0;
  const result = await spawnReviewer({
    readReviewerQuotaDecisionImpl: async () => ({ available: true, state: 'fixture', provider: 'google' }),
    rootDir: mkdtempSync(path.join(tmpdir(), 'spawn-settle-reviewer-')),
    repo: 'fixture-owner/demo',
    prNumber: 141,
    reviewerModel: 'gemini',
    botTokenEnv: 'GH_GEMINI_REVIEWER_TOKEN',
    linearTicketId: 'FIX-1',
    labels: [],
    builderTag: 'codex',
    reviewerHeadSha: 'old-head',
    reviewAttemptNumber: 1,
    reviewDbAttemptNumber: 6,
    completedRemediationRounds: 0,
    passKind: 'first-pass',
    maxRemediationRounds: 2,
    reviewerSessionUuid: 'spawn-settle-stale-head-retry',
    reviewerRuntimeAdapterOverride: {
      async spawnReviewer() {
        return {
          ok: true,
          reviewBody: '## Summary\nStale finding after retry.\n\n## Verdict\nRequest changes',
          reviewBodyDelivery: 'caller-post',
          spawnedAt: '2026-07-27T03:00:00.000Z',
        };
      },
    },
    postGitHubReviewWithCaptureImpl: async (payload) => {
      posted.push(payload);
    },
    fetchPullRequestHeadAndStateImpl: async () => {
      fetchAttempts += 1;
      if (fetchAttempts === 1) {
        const err = new Error('TLS handshake timeout');
        err.stderr = 'TLS handshake timeout';
        throw err;
      }
      return { headRefOid: 'new-head', state: 'open' };
    },
    freshnessCheckSleepImpl: async (ms) => {
      sleeps.push(ms);
    },
  });

  assert.equal(fetchAttempts, 2);
  assert.deepEqual(sleeps, [100]);
  assert.equal(result.ok, false);
  assert.equal(result.failureClass, 'stale-review-head');
  assert.deepEqual(posted, []);
});

for (const failureClass of ['stale-review-head', 'repository-state-busy']) test(`settleReviewerAttempt releases ${failureClass} claims without consuming review budget`, async () => {
  const released = [];
  const leaseReleased = [];
  const markedPosted = [];
  const { settleReviewerAttempt } = await import('../src/reviewer-spawn-settle.mjs');

  settleReviewerAttempt({
    repoPath: 'fixture-owner/demo',
    prNumber: 140,
    result: {
      ok: false,
      failureClass,
      reviewerSessionUuid: 'stale-session',
      error: 'reviewer output targeted stale head',
    },
    statements: {
      markPosted: { run: (...args) => markedPosted.push(args) },
      releaseReviewerClaim: { run: (...args) => { released.push(args); return { changes: 1 }; } },
      releaseReviewLease: { run: (...args) => { leaseReleased.push(args); return { changes: 0 }; } },
    },
    log: { warn() {} },
  });

  assert.deepEqual(markedPosted, []);
  assert.deepEqual(released, [['stale-session', 'fixture-owner/demo', 140]]);
  assert.equal(leaseReleased.length, 0);
});

test('spawnReviewer does not post unmarked adapter review bodies', async () => {
  const posted = [];
  const result = await spawnReviewer({
    readReviewerQuotaDecisionImpl: async () => ({ available: true, state: 'fixture', provider: 'google' }),
    rootDir: mkdtempSync(path.join(tmpdir(), 'spawn-settle-reviewer-')),
    repo: 'fixture-owner/demo',
    prNumber: 15,
    reviewerModel: 'gemini',
    botTokenEnv: 'GH_GEMINI_REVIEWER_TOKEN',
    linearTicketId: 'FIX-1',
    labels: [],
    builderTag: 'codex',
    reviewerHeadSha: 'def456',
    reviewAttemptNumber: 1,
    reviewDbAttemptNumber: 4,
    completedRemediationRounds: 0,
    passKind: 'first-pass',
    maxRemediationRounds: 2,
    reviewerSessionUuid: 'spawn-settle-does-not-post-unmarked-body',
    reviewerRuntimeAdapterOverride: {
      async spawnReviewer() {
        return {
          ok: true,
          reviewBody: '## Summary\nFixture body.\n\n## Verdict\nComment only',
          reattachToken: 'fixture_spawn_settle_unmarked_body',
          spawnedAt: '2026-07-27T03:00:00.000Z',
        };
      },
    },
    postGitHubReviewWithCaptureImpl: async (payload) => {
      posted.push(payload);
    },
  });

  assert.equal(result.ok, true);
  assert.deepEqual(posted, []);
});

test('spawnReviewer resolves worker_run_id from os-dispatch launch_request_id while reattach stays on request_id', async () => {
  let readBestArgs = null;
  const settled = [];
  const result = await spawnReviewer({
    readReviewerQuotaDecisionImpl: async () => ({ available: true, state: 'fixture', provider: 'google' }),
    rootDir: mkdtempSync(path.join(tmpdir(), 'spawn-settle-reviewer-')),
    repo: 'fixture-owner/demo',
    prNumber: 21,
    reviewerModel: 'gemini',
    botTokenEnv: 'GH_GEMINI_REVIEWER_TOKEN',
    linearTicketId: 'FIX-1',
    labels: [],
    builderTag: 'codex',
    reviewerHeadSha: 'sha21',
    reviewAttemptNumber: 1,
    reviewDbAttemptNumber: 2,
    completedRemediationRounds: 0,
    passKind: 'first-pass',
    maxRemediationRounds: 2,
    reviewerSessionUuid: 'spawn-settle-wcw-attribution',
    reviewerRuntimeAdapterOverride: {
      async spawnReviewer() {
        return {
          ok: true,
          reviewBody: '## Summary\nLooks good.\n\n## Verdict\nComment only',
          reviewBodyDelivery: 'caller-post',
          // Reattach remains keyed by request_id / idempotencyKey.
          reattachToken: 'code-pr:pr-21:sha21:review:reviewer:gemini:2',
          // The ledger worker_run is keyed by launch_request_id instead.
          launchRequestId: 'lrq_wcw_attribution',
          spawnedAt: '2026-07-28T03:00:00.000Z',
        };
      },
    },
    postGitHubReviewWithCaptureImpl: async () => {},
    fetchPullRequestHeadAndStateImpl: currentHead('sha21'),
    readBestReviewerEvidenceTokenUsageImpl: (args) => {
      readBestArgs = args;
      // Mimic the ledger resolving a worker_runs row from launch_request_id:
      // raw token usage carries workerRunId (before normalization strips it).
      return { workerRunId: 'run_wcw_attribution_123', input: 10, output: 20, source: 'worker-run' };
    },
    completeReviewerPassImpl: (_root, payload) => {
      settled.push(payload);
    },
  });

  assert.equal(result.ok, true);
  // Reattach still uses request_id, but WCW attribution must read by the real
  // launch_request_id surfaced by os-dispatch.
  assert.equal(readBestArgs?.launchRequestId, 'lrq_wcw_attribution');
  assert.equal(readBestArgs?.adapterSessionKey, 'code-pr:pr-21:sha21:review:reviewer:gemini:2');
  assert.deepEqual(readBestArgs?.sessionKeys, [
    'spawn-settle-wcw-attribution',
    'code-pr:pr-21:sha21:review:reviewer:gemini:2',
  ]);
  // The resolved ledger run_id must be persisted to reviewer_passes.worker_run_id,
  // surviving tagTokenUsage()/normalizeTokenUsage() (which drop attribution).
  assert.equal(settled.length, 1);
  assert.equal(settled[0].workerRunId, 'run_wcw_attribution_123');
  assert.equal(settled[0].metadata.launchRequestId, 'lrq_wcw_attribution');
});

test('spawnReviewer enriches adapter usage with worker_run_id and preserves reported total', async () => {
  const settled = [];
  const result = await spawnReviewer({
    readReviewerQuotaDecisionImpl: async () => ({ available: true, state: 'fixture', provider: 'google' }),
    rootDir: mkdtempSync(path.join(tmpdir(), 'spawn-settle-reviewer-')),
    repo: 'fixture-owner/demo',
    prNumber: 24,
    reviewerModel: 'gemini',
    botTokenEnv: 'GH_GEMINI_REVIEWER_TOKEN',
    linearTicketId: 'FIX-1',
    labels: [],
    builderTag: 'codex',
    reviewerHeadSha: 'sha24',
    reviewAttemptNumber: 1,
    reviewDbAttemptNumber: 2,
    completedRemediationRounds: 0,
    passKind: 'first-pass',
    maxRemediationRounds: 2,
    reviewerSessionUuid: 'spawn-settle-preserves-adapter-usage',
    reviewerRuntimeAdapterOverride: {
      async spawnReviewer() {
        return {
          ok: true,
          reviewBody: '## Summary\nLooks good.\n\n## Verdict\nComment only',
          reviewBodyDelivery: 'caller-post',
          reattachToken: 'sdk-request-id-24',
          launchRequestId: 'lrq_sdk_24',
          tokenUsage: {
            input: 100,
            output: 50,
            cacheRead: 11,
            cacheWrite: 7,
            reasoning: 9,
            toolContext: 5,
            total: 182,
            costUSD: 0.25,
            source: 'adapter',
          },
          spawnedAt: '2026-07-28T03:00:00.000Z',
        };
      },
    },
    postGitHubReviewWithCaptureImpl: async () => {},
    fetchPullRequestHeadAndStateImpl: currentHead('sha24'),
    readBestReviewerEvidenceTokenUsageImpl: () => ({
      workerRunId: 'wr_sdk_24',
      input: 1,
      output: 2,
      total: 3,
      costUSD: 0.01,
      source: 'session-ledger',
    }),
    completeReviewerPassImpl: (_root, payload) => {
      settled.push(payload);
    },
  });

  assert.equal(result.ok, true);
  assert.equal(settled.length, 1);
  assert.equal(settled[0].workerRunId, 'wr_sdk_24');
  assert.deepEqual(settled[0].tokenUsage, {
    input: 100,
    output: 50,
    cacheRead: 11,
    cacheWrite: 7,
    reasoning: 9,
    toolContext: 5,
    total: 182,
    guardrail: 182,
    costUSD: 0.25,
    usageTag: 'guardrail',
    source: 'adapter',
  });
});

test('spawnReviewer retries transient ledger contention and preserves adapter counters', async () => {
  const settled = [];
  const warnings = [];
  let lookupCalls = 0;
  const originalWarn = console.warn;
  console.warn = (message) => warnings.push(String(message));
  try {
    const result = await spawnReviewer({
      readReviewerQuotaDecisionImpl: async () => ({ available: true, state: 'fixture', provider: 'google' }),
      rootDir: mkdtempSync(path.join(tmpdir(), 'spawn-settle-reviewer-')),
      repo: 'fixture-owner/demo',
      prNumber: 25,
      reviewerModel: 'gemini',
      botTokenEnv: 'GH_GEMINI_REVIEWER_TOKEN',
      linearTicketId: 'FIX-1',
      labels: [],
      builderTag: 'codex',
      reviewerHeadSha: 'sha25',
      reviewAttemptNumber: 1,
      reviewDbAttemptNumber: 2,
      completedRemediationRounds: 0,
      passKind: 'first-pass',
      maxRemediationRounds: 2,
      reviewerSessionUuid: 'spawn-settle-ledger-fail-open',
      reviewerRuntimeAdapterOverride: {
        async spawnReviewer() {
          return {
            ok: true,
            reviewBody: '## Summary\nLooks good.\n\n## Verdict\nComment only',
            reviewBodyDelivery: 'caller-post',
            reattachToken: 'sdk-request-id-25',
            launchRequestId: 'lrq_sdk_25',
            tokenUsage: { input: 8, output: 13, total: 21, source: 'adapter' },
            spawnedAt: '2026-07-28T03:00:00.000Z',
          };
        },
      },
      postGitHubReviewWithCaptureImpl: async () => {},
      fetchPullRequestHeadAndStateImpl: currentHead('sha25'),
      readBestReviewerEvidenceTokenUsageImpl: () => {
        lookupCalls += 1;
        if (lookupCalls < 3) throw new Error('SQLITE_BUSY');
        return { workerRunId: 'wr_sdk_25', input: 1, output: 2, source: 'session-ledger' };
      },
      ledgerLookupSleepImpl: async () => {},
      completeReviewerPassImpl: (_root, payload) => {
        settled.push(payload);
      },
    });

    assert.equal(result.ok, true);
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(settled.length, 1);
  assert.equal(lookupCalls, 3);
  assert.equal(settled[0].workerRunId, 'wr_sdk_25');
  assert.deepEqual(settled[0].tokenUsage, {
    input: 8,
    output: 13,
    cacheRead: null,
    cacheWrite: null,
    reasoning: null,
    toolContext: null,
    total: 21,
    guardrail: 21,
    costUSD: null,
    usageTag: 'guardrail',
    source: 'adapter',
  });
  assert.equal(settled[0].tokenSource, 'adapter');
  assert.deepEqual(warnings, []);
  assert.deepEqual(settled[0].metadata.workerRunAttribution, {
    state: 'resolved',
    launchRequestId: 'lrq_sdk_25',
    workerRunId: 'wr_sdk_25',
    lookupAttempts: 3,
    lastError: null,
    retryable: false,
  });
});

test('REVIEWSETTLETOKENWAIT-01: token-only evidence settles after one lookup with repairable attribution', async () => {
  const settled = [];
  let lookupCalls = 0;
  await spawnReviewer({
    readReviewerQuotaDecisionImpl: async () => ({ available: true, state: 'fixture', provider: 'google' }),
    rootDir: mkdtempSync(path.join(tmpdir(), 'spawn-settle-reviewer-')),
    repo: 'fixture-owner/demo',
    prNumber: 251,
    reviewerModel: 'gemini',
    botTokenEnv: 'GH_GEMINI_REVIEWER_TOKEN',
    linearTicketId: 'FIX-1',
    labels: [],
    builderTag: 'codex',
    reviewerHeadSha: 'sha251',
    reviewAttemptNumber: 1,
    reviewDbAttemptNumber: 2,
    completedRemediationRounds: 0,
    passKind: 'first-pass',
    maxRemediationRounds: 2,
    reviewerSessionUuid: 'spawn-settle-token-before-worker-row',
    reviewerRuntimeAdapterOverride: {
      async spawnReviewer() {
        return {
          ok: true,
          reviewBody: '## Summary\nLooks good.\n\n## Verdict\nComment only',
          reviewBodyDelivery: 'caller-post',
          reattachToken: 'sdk-request-id-251',
          launchRequestId: 'lrq_sdk_251',
          tokenUsage: { input: 8, output: 13, total: 21, source: 'adapter' },
        };
      },
    },
    postGitHubReviewWithCaptureImpl: async () => {},
    fetchPullRequestHeadAndStateImpl: currentHead('sha251'),
    readBestReviewerEvidenceTokenUsageImpl: () => {
      lookupCalls += 1;
      if (lookupCalls < 3) {
        return { input: 1, output: 2, total: 3, source: 'session-ledger' };
      }
      return {
        workerRunId: 'wr_sdk_251',
        input: 1,
        output: 2,
        total: 3,
        source: 'session-ledger',
      };
    },
    ledgerLookupSleepImpl: async () => {},
    completeReviewerPassImpl: (_root, payload) => settled.push(payload),
  });

  // A worker-run row lands with worker-pool capture, not within a 25/75 ms
  // pause: the settle records `pending` and leaves the row to the backfill.
  assert.equal(lookupCalls, 1);
  assert.equal(settled[0].workerRunId, null);
  assert.deepEqual(settled[0].metadata.workerRunAttribution, {
    state: 'pending',
    launchRequestId: 'lrq_sdk_251',
    workerRunId: null,
    lookupAttempts: 1,
    lastError: 'worker-run-not-yet-visible',
    retryable: true,
  });
});

test('spawnReviewer leaves repairable attribution after bounded transient ledger failures', async () => {
  const settled = [];
  const warnings = [];
  let lookupCalls = 0;
  const originalWarn = console.warn;
  console.warn = (message) => warnings.push(String(message));
  try {
    await spawnReviewer({
      readReviewerQuotaDecisionImpl: async () => ({ available: true, state: 'fixture', provider: 'google' }),
      rootDir: mkdtempSync(path.join(tmpdir(), 'spawn-settle-reviewer-')),
      repo: 'fixture-owner/demo',
      prNumber: 26,
      reviewerModel: 'gemini',
      botTokenEnv: 'GH_GEMINI_REVIEWER_TOKEN',
      linearTicketId: 'FIX-1',
      labels: [],
      builderTag: 'codex',
      reviewerHeadSha: 'sha26',
      reviewAttemptNumber: 1,
      reviewDbAttemptNumber: 2,
      completedRemediationRounds: 0,
      passKind: 'first-pass',
      maxRemediationRounds: 2,
      reviewerSessionUuid: 'spawn-settle-ledger-pending',
      reviewerRuntimeAdapterOverride: {
        async spawnReviewer() {
          return {
            ok: true,
            reattachToken: 'sdk-request-id-26',
            launchRequestId: 'lrq_sdk_26',
            tokenUsage: { input: 8, output: 13, total: 21, source: 'adapter' },
          };
        },
      },
      readBestReviewerEvidenceTokenUsageImpl: () => {
        lookupCalls += 1;
        throw Object.assign(new Error('database is locked'), { code: 'EIO' });
      },
      ledgerLookupSleepImpl: async () => {},
      completeReviewerPassImpl: (_root, payload) => settled.push(payload),
    });
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(lookupCalls, 3);
  assert.equal(settled[0].workerRunId, null);
  assert.equal(settled[0].metadata.launchRequestId, 'lrq_sdk_26');
  assert.deepEqual(settled[0].metadata.workerRunAttribution, {
    state: 'pending',
    launchRequestId: 'lrq_sdk_26',
    workerRunId: null,
    lookupAttempts: 3,
    lastError: 'sqlite-busy',
    retryable: true,
  });
  assert.match(warnings[0] || '', /attempts=3: sqlite-busy/);
});

test('spawnReviewer persists worker_run_id onto reviewer_passes for SDK-dispatched settles', async () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'spawn-settle-sdk-attribution-'));
  try {
    const ledgerDb = path.join(rootDir, 'ledger.db');
    let settledRow = null;
    createSessionLedgerDb(ledgerDb, {
      runtimeSessions: [
        {
          session_id: 'rs_sdk',
          adapter_session_key: 'sdk-request-id-21',
          total_input_tokens: 31,
          total_output_tokens: 12,
          total_cache_read_tokens: 0,
          total_cache_write_tokens: 0,
          total_cost_usd: 0.09,
          source_path: rootDir,
          started_at: '2026-07-28T03:00:00.000Z',
          ended_at: '2026-07-28T03:02:00.000Z',
        },
      ],
      workerRuns: [
        {
          run_id: 'wr_sdk_21',
          launch_request_id: 'lrq_sdk_21',
          session_id: 'rs_sdk',
          status: 'succeeded',
          token_usage_input: 31,
          token_usage_output: 12,
          token_usage_guardrail: 43,
          token_usage_cost_usd: 0.09,
          token_usage_source: 'session-ledger',
          started_at: '2026-07-28T03:00:00.000Z',
          ended_at: '2026-07-28T03:02:00.000Z',
          updated_at: '2026-07-28T03:02:00.000Z',
        },
      ],
    });
    beginReviewerPass(rootDir, {
      repo: 'fixture-owner/demo',
      prNumber: 121,
      attemptNumber: 2,
      reviewerClass: 'gemini',
      reviewerModel: 'gemini',
      passKind: 'first-pass',
      startedAt: '2026-07-28T03:00:00.000Z',
    });

    await spawnReviewer({
      readReviewerQuotaDecisionImpl: async () => ({ available: true, state: 'fixture', provider: 'google' }),
      rootDir,
      repo: 'fixture-owner/demo',
      prNumber: 121,
      reviewerModel: 'gemini',
      botTokenEnv: 'GH_GEMINI_REVIEWER_TOKEN',
      linearTicketId: 'FIX-1',
      labels: [],
      builderTag: 'codex',
      reviewerHeadSha: 'sha121',
      reviewAttemptNumber: 1,
      reviewDbAttemptNumber: 2,
      completedRemediationRounds: 0,
      passKind: 'first-pass',
      maxRemediationRounds: 2,
      reviewerSessionUuid: 'spawn-settle-sdk-attribution',
      reviewerRuntimeAdapterOverride: {
        async spawnReviewer() {
          return {
            ok: true,
            reviewBody: '## Summary\nLooks good.\n\n## Verdict\nComment only',
            reviewBodyDelivery: 'caller-post',
            reattachToken: 'sdk-request-id-21',
            launchRequestId: 'lrq_sdk_21',
            tokenUsage: { total: 123 },
            spawnedAt: '2026-07-28T03:00:00.000Z',
          };
        },
      },
      postGitHubReviewWithCaptureImpl: async () => {},
      fetchPullRequestHeadAndStateImpl: currentHead('sha121'),
      readBestReviewerEvidenceTokenUsageImpl: (args) => readBestReviewerEvidenceTokenUsage({
        ...args,
        ledgerTarget: { backend: 'sqlite', path: ledgerDb },
        env: { AGENT_OS_CONFIG_PATH: '/dev/null' },
        rootDir,
        transcriptFallback: false,
      }),
      completeReviewerPassImpl: (_root, payload) => {
        settledRow = completeReviewerPass(rootDir, payload);
        return settledRow;
      },
    });

    assert.equal(settledRow?.worker_run_id, 'wr_sdk_21');
    assert.equal(JSON.parse(settledRow?.metadata_json || '{}').launchRequestId, 'lrq_sdk_21');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('spawnReviewer settles worker_run_id null when no worker run resolves (cli-direct path)', async () => {
  const settled = [];
  let lookupLaunchRequestId = null;
  const result = await spawnReviewer({
    readReviewerQuotaDecisionImpl: async () => ({ available: true, state: 'fixture', provider: 'google' }),
    rootDir: mkdtempSync(path.join(tmpdir(), 'spawn-settle-reviewer-')),
    repo: 'fixture-owner/demo',
    prNumber: 22,
    reviewerModel: 'gemini',
    botTokenEnv: 'GH_GEMINI_REVIEWER_TOKEN',
    linearTicketId: 'FIX-1',
    labels: [],
    builderTag: 'codex',
    reviewerHeadSha: 'sha22',
    reviewAttemptNumber: 1,
    reviewDbAttemptNumber: 2,
    completedRemediationRounds: 0,
    passKind: 'first-pass',
    maxRemediationRounds: 2,
    reviewerSessionUuid: 'spawn-settle-wcw-null',
    reviewerRuntimeAdapterOverride: {
      async spawnReviewer() {
        return {
          ok: true,
          reviewBody: '## Summary\nLooks good.\n\n## Verdict\nComment only',
          reviewBodyDelivery: 'caller-post',
          reattachToken: 'lrq_wcw_null',
          spawnedAt: '2026-07-28T03:00:00.000Z',
        };
      },
    },
    postGitHubReviewWithCaptureImpl: async () => {},
    fetchPullRequestHeadAndStateImpl: currentHead('sha22'),
    readBestReviewerEvidenceTokenUsageImpl: ({ launchRequestId }) => {
      lookupLaunchRequestId = launchRequestId;
      // A request-shaped reattach token may collide with a real worker launch.
      // It must never be passed as the launch selector or persisted as a match.
      return launchRequestId === 'lrq_wcw_null'
        ? { workerRunId: 'wr_unrelated_collision', input: 99, output: 99 }
        : null;
    },
    ledgerLookupSleepImpl: async () => {},
    completeReviewerPassImpl: (_root, payload) => {
      settled.push(payload);
    },
  });

  assert.equal(result.ok, true);
  assert.equal(settled.length, 1);
  assert.equal(lookupLaunchRequestId, null, 'reattach token is not a launch selector');
  assert.equal(settled[0].workerRunId, null);
  assert.equal(settled[0].metadata.launchRequestId, null);
  assert.equal(settled[0].metadata.reattachToken, 'lrq_wcw_null');
  // REVIEWSETTLETOKENWAIT-01: no launch id means no worker run can ever be
  // attributed. One attempt, and a reason distinct from a timing miss.
  assert.deepEqual(settled[0].metadata.workerRunAttribution, {
    state: 'not-applicable',
    launchRequestId: null,
    workerRunId: null,
    lookupAttempts: 1,
    lastError: 'worker-run-not-attributable',
    retryable: false,
    reason: 'missing-launch-request-id',
  });
});

test('spawnReviewer preserves worker run_id when the adapter throws (error-path attribution)', async () => {
  const settled = [];
  // spawnReviewer settles the failed pass and re-throws; the attribution run_id
  // surfaced on err.tokenUsage must survive onto the settled pass.
  await assert.rejects(
    spawnReviewer({
      readReviewerQuotaDecisionImpl: async () => ({ available: true, state: 'fixture', provider: 'google' }),
      rootDir: mkdtempSync(path.join(tmpdir(), 'spawn-settle-reviewer-')),
      repo: 'fixture-owner/demo',
      prNumber: 23,
      reviewerModel: 'gemini',
      botTokenEnv: 'GH_GEMINI_REVIEWER_TOKEN',
      linearTicketId: 'FIX-1',
      labels: [],
      builderTag: 'codex',
      reviewerHeadSha: 'sha23',
      reviewAttemptNumber: 1,
      reviewDbAttemptNumber: 2,
      completedRemediationRounds: 0,
      passKind: 'first-pass',
      maxRemediationRounds: 2,
      reviewerSessionUuid: 'spawn-settle-wcw-error-path',
      reviewerRuntimeAdapterOverride: {
        async spawnReviewer() {
          // Worker crashed mid-run but surfaced its ledger run_id on the error.
          throw Object.assign(new Error('reviewer worker crashed'), {
            tokenUsage: { workerRunId: 'run_wcw_error_path', input: 3, output: 4, source: 'worker-run' },
          });
        },
      },
      postGitHubReviewWithCaptureImpl: async () => {},
      completeReviewerPassImpl: (_root, payload) => {
        settled.push(payload);
      },
    }),
    /reviewer worker crashed/,
  );

  assert.equal(settled.length, 1);
  assert.equal(settled[0].status, 'failed');
  assert.equal(settled[0].workerRunId, 'run_wcw_error_path');
});


test('SEATIDLE-03: durable post timestamp and released process reservation precede slow token settlement', { timeout: 5000 }, async () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'seatidle-post-origin-'));
  const postedAt = '2026-01-02T03:04:05.000Z';
  let releaseLedger, notifyPosted, observed;
  const ledger = new Promise(resolve => { releaseLedger = resolve; });
  const posted = new Promise(resolve => { notifyPosted = resolve; });
  let completed = false;
  const running = spawnReviewer({ rootDir, repo: 'example/review-fixture', prNumber: 201,
    reviewerModel: 'codex', builderTag: 'claude-code', botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
    reviewerHeadSha: 'synthetic-head', reviewerSessionUuid: 'synthetic-session',
    reviewAttemptNumber: 1, reviewDbAttemptNumber: 1, maxRemediationRounds: 2,
    readReviewerQuotaDecisionImpl: async () => ({ available: true, state: 'disabled' }),
    reviewerRuntimeAdapterOverride: { async spawnReviewer() {
      return { ok: true, reviewBody: 'Synthetic review', reviewBodyDelivery: 'caller-post' };
    } },
    fetchPullRequestHeadAndStateImpl: currentHead('synthetic-head'),
    postGitHubReviewWithCaptureImpl: async () => {
      const stateDb = openReviewStateDb(rootDir);
      try { stateDb.prepare(`UPDATE reviewer_passes SET body_captured_at = ?, gh_comment_id = 'synthetic-review',
        reviewer_model = 'fixture-resolved-model'
        WHERE repo = 'example/review-fixture' AND pr_number = 201`).run(postedAt); }
      finally { stateDb.close(); }
    },
    onPostOperationSettled: result => {
      observed = { postedAt: result.durablePostedAt, verifiedAt: result.verifiedReviewerPostedAt,
        active: activeReviewerSpawns.size };
      notifyPosted();
    },
    readBestReviewerEvidenceTokenUsageImpl: () => ledger,
    ledgerLookupSleepImpl: async () => {},
  }).then(result => { completed = true; return result; });
  try {
    await posted;
    assert.equal(observed.postedAt, Date.parse(postedAt));
    assert.equal(observed.verifiedAt, Date.parse(postedAt));
    assert.equal(observed.active, 0, 'accounting must not retain a process reservation');
    assert.equal(completed, false);
  } finally {
    releaseLedger(null);
    await running;
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('budget-deferred reviewer releases claim and credential slot before accounting finishes', async t => {
  const { reviewerBudgetDeferralReceipt } = await import('../src/reviewer-github-budget.mjs');
  const { GitHubBudgetDeferredError } = await import('../src/rate-limit-throttle.mjs');
  const { readCascadeState, shouldBackoffReviewerSpawn } = await import('../src/reviewer-cascade.mjs');
  const { runBoundedReviewerDispatchQueue } = await import('../src/watcher-reviewer-pool.mjs');
  const rootDir = mkdtempSync(path.join(tmpdir(), 'budget-settle-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const db = openReviewStateDb(rootDir);
  ensureReviewStateSchema(db);
  t.after(() => db.close());
  db.prepare(`INSERT INTO reviewed_prs (repo, pr_number, reviewed_at, reviewer,
    review_status, reviewer_session_uuid, reviewer_head_sha, reviewer_pgid,
    reviewer_lease_expires_at, review_attempts, infra_auto_recover_attempts)
    VALUES ('example/project', 7, '2026-01-01', 'gemini', 'reviewing', 'budget-session', 'current',
      123, '2026-06-06T13:00:00Z', 2, 3)`).run();
  const resetAt = new Date(Date.now() + 3600_000).toISOString();
  const receipt = reviewerBudgetDeferralReceipt(new GitHubBudgetDeferredError({
    resource: 'core', remaining: 0, resetAt, credential: 'synthetic-credential',
  }));
  const events = [];
  let finishAccounting;
  const accounting = new Promise(resolve => { finishAccounting = resolve; });
  let firstRun;
  const summary = await runBoundedReviewerDispatchQueue([
    { repoPath: 'example/project', prNumber: 7, reviewerModel: 'gemini',
      async run() {
        firstRun = spawnReviewer({
          rootDir, repo: 'example/project', prNumber: 7, reviewerModel: 'gemini',
          reviewerHeadSha: 'current', reviewerSessionUuid: 'budget-session', reviewAttemptNumber: 3,
          readReviewerQuotaDecisionImpl: async () => ({ available: true, state: 'fixture', provider: 'google' }),
          reviewerRuntimeAdapterOverride: { async spawnReviewer() {
            return { ok: false, failureClass: 'github-budget-deferred', stderrTail: receipt };
          } },
          beginReviewerPassImpl() {},
          completeReviewerPassImpl: async (_root, pass) => {
            assert.equal(pass.status, 'cancelled');
            assert.equal(pass.metadata.failureClass, 'github-budget-deferred');
            await accounting; events.push('accounted');
          },
          readBestReviewerEvidenceTokenUsageImpl: async () => null,
          postGitHubReviewWithCaptureImpl: async () => assert.fail('deferral cannot post'),
          onPostOperationSettled: result => {
            const settlement = settleReviewerAttempt({ rootDir, repoPath: 'example/project', prNumber: 7,
              result, reviewerSessionUuid: 'budget-session', reviewerModel: 'gemini',
              statements: { releaseReviewerClaim: prepareReleaseReviewerClaim(db) } });
            assert.equal(settlement.posted, false, 'no post-success handoff');
            assert.equal(activeReviewerSpawns.size, 0);
            events.push('released');
            this.admissionReleaseCapacity();
          },
        });
        return firstRun;
      } },
    { repoPath: 'example/project', prNumber: 8, reviewerModel: 'gemini', async run() {
      events.push('next-review');
      this.admissionReleaseCapacity();
    } },
  ], { maxConcurrent: 2, geminiCredentialConcurrency: 1, splitPostReviewSettlement: true,
    logger: { log() {}, warn() {}, error() {} } });
  assert.equal(summary.dispatched, 2);
  assert.deepEqual(events, ['released', 'next-review']);
  const row = db.prepare('SELECT * FROM reviewed_prs WHERE pr_number=7').get();
  assert.equal(row.review_status, 'pending');
  for (const field of ['reviewer_session_uuid', 'reviewer_pgid', 'reviewer_head_sha', 'reviewer_lease_expires_at']) {
    assert.equal(row[field], null, field);
  }
  assert.equal(row.review_attempts, 2);
  assert.equal(row.infra_auto_recover_attempts, 3);
  assert.equal(readCascadeState(rootDir, { repo: 'example/project', prNumber: 7 }).nextRetryAfter, resetAt);
  assert.equal(shouldBackoffReviewerSpawn(rootDir, { repo: 'example/project', prNumber: 7, reviewerModel: 'gemini' }).shouldBackoff, true);
  finishAccounting();
  await firstRun;
  assert.deepEqual(events, ['released', 'next-review', 'accounted']);
});

test('late budget deferral preserves a replacement claim and its scheduling', async t => {
  const { readCascadeState } = await import('../src/reviewer-cascade.mjs');
  const rootDir = mkdtempSync(path.join(tmpdir(), 'budget-replaced-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const result = settleReviewerAttempt({ rootDir, repoPath: 'example/project', prNumber: 7,
    reviewerSessionUuid: 'old-session', reviewerModel: 'gemini',
    result: { ok: false, failureClass: 'github-budget-deferred', stderrTail:
      '[reviewer-github-budget-deferred] ' + JSON.stringify({ resource: 'core', credential: 'synthetic-credential',
        remaining: 0, resetAt: new Date(Date.now() + 3600_000).toISOString() }) },
    statements: {
      getReviewRow: { get: () => ({ review_status: 'reviewing', reviewer_session_uuid: 'replacement-session' }) },
      releaseReviewerClaim: { run: () => assert.fail('replacement claim must remain intact') },
    } });
  assert.equal(result.posted, false);
  assert.equal(result.reason, 'budget-deferral-claim-mismatch');
  assert.equal(readCascadeState(rootDir, { repo: 'example/project', prNumber: 7 }), null);
});

for (const replacement of [false, true]) test(`malformed budget receipt releases only its own claim (replacement=${replacement})`, async t => {
  const { readCascadeState } = await import('../src/reviewer-cascade.mjs');
  const rootDir = mkdtempSync(path.join(tmpdir(), 'malformed-budget-settlement-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const diagnostics = [], releases = [];
  const result = settleReviewerAttempt({ rootDir, repoPath: 'example/project', prNumber: 7,
    result: { ok: false, failureClass: 'github-budget-deferred', stderrTail: 'truncated receipt' },
    reviewerSessionUuid: 'original-session', reviewerModel: 'gemini',
    log: { error: message => diagnostics.push(message), warn() {} },
    statements: {
      getReviewRow: { get: () => ({ review_status: 'reviewing',
        reviewer_session_uuid: replacement ? 'replacement-session' : 'original-session' }) },
      releaseReviewerClaim: { run: (...args) => { releases.push(args); return { changes: 1 }; } },
    } });
  assert.equal(result.posted, false);
  assert.equal(result.reason, replacement ? 'budget-deferral-claim-mismatch' : 'budget-deferral-malformed-receipt');
  assert.deepEqual(releases, replacement ? [] : [['original-session', 'example/project', 7]]);
  assert.equal(diagnostics.length, replacement ? 0 : 1);
  const cascade = readCascadeState(rootDir, { repo: 'example/project', prNumber: 7 });
  if (replacement) assert.equal(cascade, null);
  else assert.ok(Date.parse(cascade.nextRetryAfter) > Date.parse(cascade.lastFailureAt));
});

function tokenWaitSpawnArgs({ prNumber, launchRequestId = null, readImpl, settled, ledgerLookupBoundMs }) {
  return {
    readReviewerQuotaDecisionImpl: async () => ({ available: true, state: 'fixture', provider: 'google' }),
    rootDir: mkdtempSync(path.join(tmpdir(), 'spawn-settle-token-wait-')),
    repo: 'fixture-owner/demo',
    prNumber,
    reviewerModel: 'gemini',
    botTokenEnv: 'GH_GEMINI_REVIEWER_TOKEN',
    linearTicketId: 'FIX-1',
    labels: [],
    builderTag: 'codex',
    reviewerHeadSha: `sha${prNumber}`,
    reviewAttemptNumber: 1,
    reviewDbAttemptNumber: 2,
    completedRemediationRounds: 0,
    passKind: 'first-pass',
    maxRemediationRounds: 2,
    reviewerSessionUuid: `spawn-settle-token-wait-${prNumber}`,
    reviewerRuntimeAdapterOverride: {
      async spawnReviewer() {
        return {
          ok: true,
          reviewBody: '## Summary\nLooks good.\n\n## Verdict\nComment only',
          reviewBodyDelivery: 'caller-post',
          reattachToken: `sdk-request-id-${prNumber}`,
          ...(launchRequestId ? { launchRequestId } : {}),
          tokenUsage: { input: 8, output: 13, total: 21, source: 'adapter' },
        };
      },
    },
    postGitHubReviewWithCaptureImpl: async () => {},
    fetchPullRequestHeadAndStateImpl: currentHead(`sha${prNumber}`),
    readBestReviewerEvidenceTokenUsageImpl: readImpl,
    ledgerLookupSleepImpl: async () => {},
    ...(ledgerLookupBoundMs == null ? {} : { ledgerLookupBoundMs }),
    completeReviewerPassImpl: (_root, payload) => settled.push(payload),
  };
}

function captureConsoleLog() {
  const lines = [];
  const original = console.log;
  console.log = (...args) => { lines.push(args.map(String).join(' ')); };
  return { lines, restore: () => { console.log = original; } };
}

test('REVIEWSETTLETOKENWAIT-01: a structurally unattributable settle makes one attempt and logs its reason', async () => {
  const settled = [];
  let lookupCalls = 0;
  const log = captureConsoleLog();
  try {
    await spawnReviewer(tokenWaitSpawnArgs({
      prNumber: 301, settled, readImpl: async () => { lookupCalls += 1; return null; },
    }));
  } finally { log.restore(); }
  assert.equal(lookupCalls, 1, 'no launch id: retrying can never surface a worker run');
  assert.equal(settled.length, 1);
  assert.equal(settled[0].metadata.workerRunAttribution.lastError, 'worker-run-not-attributable');
  assert.equal(settled[0].metadata.workerRunAttribution.reason, 'missing-launch-request-id');
  const summary = log.lines.find((line) => line.includes('step=token-ledger-lookup'));
  assert.match(summary || '', /pr=301 step=token-ledger-lookup elapsed_ms=\d+ attempts=1 reason=worker-run-not-attributable deferred=false/);
});

test('REVIEWSETTLETOKENWAIT-01: an unready ledger miss is logged at info, not hidden', async () => {
  const settled = [];
  const log = captureConsoleLog();
  try {
    await spawnReviewer(tokenWaitSpawnArgs({
      prNumber: 302, launchRequestId: 'lrq_fixture_302', settled, readImpl: async () => null,
    }));
  } finally { log.restore(); }
  assert.match(log.lines.find((line) => line.includes('step=token-ledger-lookup')) || '',
    /attempts=1 reason=worker-run-not-yet-visible deferred=false/);
  assert.equal(settled[0].metadata.workerRunAttribution.state, 'pending');
});

test('REVIEWSETTLETOKENWAIT-01: a slow ledger read cannot hold settlement past the bound, and late evidence backfills the pass', async () => {
  const settled = [];
  let lookupCalls = 0;
  let releaseRead;
  const slowRead = new Promise((resolve) => { releaseRead = resolve; });
  const startedAt = Date.now();
  const log = captureConsoleLog();
  let result;
  try {
    result = await spawnReviewer(tokenWaitSpawnArgs({
      prNumber: 303, launchRequestId: 'lrq_fixture_303', settled, ledgerLookupBoundMs: 50,
      readImpl: () => { lookupCalls += 1; return slowRead; },
    }));
  } finally { log.restore(); }
  // The reader is still blocked, yet settlement returned within the bound.
  assert.equal(result.ok, true);
  assert.ok(Date.now() - startedAt < 5_000, 'settlement waited on a blocked ledger read');
  assert.equal(lookupCalls, 1);
  assert.equal(settled.length, 1);
  assert.equal(settled[0].tokenUsage.input, 8, 'runtime usage still settles immediately');
  assert.equal(settled[0].workerRunId, null);
  assert.deepEqual(settled[0].metadata.workerRunAttribution, {
    state: 'pending',
    launchRequestId: 'lrq_fixture_303',
    workerRunId: null,
    lookupAttempts: 1,
    lastError: 'settle-bound-exceeded',
    retryable: true,
  });
  assert.match(log.lines.find((line) => line.includes('step=token-ledger-lookup')) || '',
    /attempts=1 reason=settle-bound-exceeded deferred=true/);

  // The ledger answers later: the deferred backfill patches the same pass.
  releaseRead({ workerRunId: 'wr_fixture_303', model: 'fixture-model', input: 1, output: 2, source: 'session-ledger' });
  for (let i = 0; i < 100 && settled.length < 2; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(settled.length, 2, 'late ledger evidence was not backfilled');
  const backfill = settled[1];
  assert.equal(backfill.attemptNumber, settled[0].attemptNumber);
  assert.equal(backfill.passKind, 'first-pass');
  assert.equal(backfill.status, settled[0].status);
  assert.equal(backfill.workerRunId, 'wr_fixture_303');
  assert.equal(backfill.tokenUsage.input, 8, 'runtime counts keep precedence over ledger counts');
  assert.equal(backfill.metadata.reviewerSessionUuid, 'spawn-settle-token-wait-303');
  assert.deepEqual(backfill.metadata.workerRunAttribution, {
    state: 'resolved',
    launchRequestId: 'lrq_fixture_303',
    workerRunId: 'wr_fixture_303',
    lookupAttempts: 1,
    lastError: null,
    retryable: false,
  });
});

test('REVIEWSETTLETOKENWAIT-01: a deferred read that later fails leaves the settled pass untouched', async () => {
  const settled = [];
  let rejectRead;
  const slowRead = new Promise((_resolve, reject) => { rejectRead = reject; });
  await spawnReviewer(tokenWaitSpawnArgs({
    prNumber: 304, launchRequestId: 'lrq_fixture_304', settled, ledgerLookupBoundMs: 20,
    readImpl: () => slowRead,
  }));
  rejectRead(new Error('reviewer token ledger worker timed out'));
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(settled.length, 1);
  assert.equal(settled[0].metadata.workerRunAttribution.state, 'pending');
});

test('REVIEWSETTLETOKENWAIT-01: backfill resolving before a token-only deferred read does not regress attribution', async () => {
  let releaseRead;
  const slowRead = new Promise((resolve) => { releaseRead = resolve; });
  const args = tokenWaitSpawnArgs({
    prNumber: 305, launchRequestId: 'lrq_fixture_305', ledgerLookupBoundMs: 50,
    readImpl: () => slowRead,
  });
  // Use production completeReviewerPass so the SQLite row is durably updated
  delete args.completeReviewerPassImpl;
  const db = openReviewStateDb(args.rootDir);
  ensureReviewStateSchema(db);

  const log = captureConsoleLog();
  try {
    const result = await spawnReviewer(args);
    assert.equal(result.ok, true);

    // Initial settle left attribution pending
    let row = db.prepare('SELECT worker_run_id, metadata_json, token_input FROM reviewer_passes WHERE pr_number = 305').get();
    assert.equal(row.worker_run_id, null);
    assert.equal(JSON.parse(row.metadata_json).workerRunAttribution.state, 'pending');

    // Backfill resolves the worker run while deferred read is in-flight
    completeReviewerPass(args.rootDir, {
      repo: args.repo, prNumber: 305, attemptNumber: 2, passKind: 'first-pass', status: 'completed',
      workerRunId: 'wr_backfill_305',
      metadata: {
        reviewerSessionUuid: args.reviewerSessionUuid,
        launchRequestId: 'lrq_fixture_305',
        workerRunAttribution: {
          state: 'resolved',
          launchRequestId: 'lrq_fixture_305',
          workerRunId: 'wr_backfill_305',
          lookupAttempts: 2,
          lastError: null,
          retryable: false,
        },
      },
    });

    row = db.prepare('SELECT worker_run_id, metadata_json, token_input FROM reviewer_passes WHERE pr_number = 305').get();
    assert.equal(row.worker_run_id, 'wr_backfill_305');
    assert.equal(JSON.parse(row.metadata_json).workerRunAttribution.state, 'resolved');

    // Late evidence returns token counts but NO workerRunId
    releaseRead({ model: 'fixture-model', rateLimits: [{ limitId: 'limit-305', usedPercent: 50 }], source: 'session-ledger' });
    // Wait for deferred replay
    for (let i = 0; i < 100 && !log.lines.some((line) => line.includes('pr=305 step=token-ledger-backfill')); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    const backfillLog = log.lines.find((line) => line.includes('pr=305 step=token-ledger-backfill'));
    assert.match(backfillLog || '', /pr=305 step=token-ledger-backfill elapsed_ms=\d+ worker_run=resolved/);

    row = db.prepare('SELECT worker_run_id, metadata_json, token_input FROM reviewer_passes WHERE pr_number = 305').get();
    assert.equal(row.worker_run_id, 'wr_backfill_305', 'worker_run_id preserved');
    const finalMeta = JSON.parse(row.metadata_json);
    assert.equal(finalMeta.workerRunAttribution.state, 'resolved', 'attribution did not regress to pending');
    assert.equal(finalMeta.workerRunAttribution.workerRunId, 'wr_backfill_305');
    assert.equal(finalMeta.workerRunAttribution.lookupAttempts, 2);
    assert.equal(finalMeta.workerRunAttribution.retryable, false);
  } finally {
    log.restore();
    db.close();
  }
});
