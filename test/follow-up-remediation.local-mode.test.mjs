import './helpers/review-cli-resolver-fixture.mjs';
import { serviceFixtureExec } from './helpers/codex-service-fixture.mjs';
import './helpers/registry-session-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGithubOwnerTokenSelector } from '../src/github-owner-token.mjs';
import { OWNER_AUTH_HOLD, selectRemediationReadRoute } from '../src/remediation-owner-auth.mjs';
import {
  _resetReviewerTokenRefreshClockForTest,
  refreshFollowUpGithubToken,
} from '../src/reviewer-broker-refresh.mjs';
import { fixtureAdapterBin, tokenFixture } from './helpers/github-adapter-token-fixture.mjs';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  consumeFollowUpJobsUntilCapacity,
  createRemediationRuntime,
  reconcileFollowUpJob,
} from '../src/follow-up-remediation.mjs';
import {
  createFollowUpJob,
  readFollowUpJob,
} from '../src/follow-up-jobs.mjs';

async function withLocalReplyEnv(workDir, run) {
  const authDir = path.join(workDir, '.codex');
  const authPath = path.join(authDir, 'auth.json');
  const repliesRoot = path.join(workDir, 'local-replies');
  mkdirSync(authDir, { recursive: true });
  mkdirSync(repliesRoot, { recursive: true });
  writeFileSync(authPath, JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: { access_token: 'access-token', refresh_token: 'refresh-token' },
  }), 'utf8');

  const previous = {
    ADV_REPLIES_ROOT: process.env.ADV_REPLIES_ROOT,
    CODEX_AUTH_PATH: process.env.CODEX_AUTH_PATH,
    CODEX_CLI_PATH: process.env.CODEX_CLI_PATH,
    CODEX_HOME: process.env.CODEX_HOME,
    HOME: process.env.HOME,
    HQ_ROOT: process.env.HQ_ROOT,
    GH_TOKEN: process.env.GH_TOKEN,
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    FOLLOW_UP_GH_AUTH_VIA_BROKER: process.env.FOLLOW_UP_GH_AUTH_VIA_BROKER,
    GHA_ADAPTER_BIN: process.env.GHA_ADAPTER_BIN,
  };

  process.env.ADV_REPLIES_ROOT = repliesRoot;
  process.env.CODEX_AUTH_PATH = authPath;
  process.env.CODEX_CLI_PATH = '/usr/bin/true';
  process.env.CODEX_HOME = authDir;
  process.env.HOME = workDir;
  process.env.GH_TOKEN = process.env.GITHUB_TOKEN = 'synthetic-home-service-token';
  process.env.FOLLOW_UP_GH_AUTH_VIA_BROKER = 'false';
  delete process.env.HQ_ROOT;

  try {
    return await run(repliesRoot);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function writeValidReply(replyPath, job) {
  writeFileSync(replyPath, `${JSON.stringify({
    kind: 'adversarial-review-remediation-reply',
    schemaVersion: 1,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'completed',
    summary: 'Applied the remediation changes.',
    validation: ['node --test test/follow-up-remediation.local-mode.test.mjs'],
    addressed: [],
    pushback: [],
    blockers: [],
    reReview: {
      requested: true,
      reason: 'Local-mode reply path now matches prompt and reconcile expectations.',
    },
  }, null, 2)}\n`, 'utf8');
}

function greenCiGate() {
  return {
    state: 'green',
    conclusion: 'SUCCESS',
    headSha: 'ci-green-head',
    totalExternalChecks: 3,
    failedChecks: [],
    pendingChecks: [],
  };
}

test('local drain skips a short-role job and hands off a Gemini finding through the normal reply path', async () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-local-'));
  const repo = 'example/local-mode';

  await withLocalReplyEnv(rootDir, async (repliesRoot) => {
    const short = createFollowUpJob({
      branch: 'fixture/remediation', rootDir, repo: 'aaa-other-org/project', prNumber: 427,
      reviewerModel: 'codex', reviewerRole: 'codex-reviewer', builderTag: 'claude-code',
      reviewBody: '## Summary\nFix the finding.\n\n## Verdict\nRequest changes',
      reviewPostedAt: '2026-05-04T07:59:00.000Z', critical: false,
    });
    createFollowUpJob({ builderTag: 'claude-code', branch: 'fixture/remediation',
      rootDir,
      repo,
      prNumber: 428,
      reviewerModel: 'gemini',
      reviewerRole: 'gemini-reviewer',
      linearTicketId: 'FIXTURE-428',
      reviewBody: '## Summary\nFix local-mode remediation reply landing.\n\n## Verdict\nRequest changes',
      reviewPostedAt: '2026-05-04T08:00:00.000Z',
      critical: false,
    });

    let capturedEnv;
    const requests = [];
    const minTokenLifetimeMs = 22 * 60 * 1000;
    const tokens = createGithubOwnerTokenSelector({ readHomeOwner: () => 'laceyenterprises',
      now: () => 1000,
      mint: async ({ role, repo, force }) => {
        requests.push({ role, repo, force });
        return { token: 'synthetic-short-owner-token', expiresAtMs: 1000 + minTokenLifetimeMs };
      },
    });
    const drained = await consumeFollowUpJobsUntilCapacity({
      maxConcurrent: 1,
      minTokenLifetimeMs,
      selectRemediationReadRouteImpl: options => selectRemediationReadRoute({ ...options, tokens }),
      credentialBrokerReadyImpl: async () => ({ ready: true }),
      execFileSyncImpl: serviceFixtureExec,
      guardStackedBaseImpl: async () => null,
        rootDir,
        promptTemplate: 'Reply path: ${REPLY_PATH}',
        readTaskBriefImpl: async ({ job }) => {
          assert.equal(job.prNumber, 428);
          return { text: 'Keep the example heading exactly as written.', truncated: false };
        },
        now: () => '2026-05-04T09:30:00.000Z',
        execFileImpl: async (command, args) => {
          if (command === 'git' && args[0] === 'clone') {
            mkdirSync(path.join(args.at(-1), '.git'), { recursive: true });
          }
          if (command === 'gh' && args[0] === 'api' && /\/pulls\//.test(args[1])) {
            return {
              stdout: JSON.stringify({
                base: { ref: 'main' },
                head: { ref: 'remediation-head', repo: { full_name: 'laceyenterprises/agent-os' } },
              }),
              stderr: '',
            };
          }
          return { stdout: '', stderr: '' };
        },
        spawnImpl: (_command, _args, options) => {
          capturedEnv = options.env;
          return { pid: 7777, unref() {} };
        },
    });

    assert.equal(drained.spawned, 1);
    const consumed = drained.results.find(result => result.consumed);
    assert.equal(consumed.job.prNumber, 428);
    assert.deepEqual(requests, [{ role: 'codex-reviewer', repo: short.job.repo, force: true }]);
    const held = readFollowUpJob(short.jobPath);
    assert.equal(held.status, 'pending');
    assert.equal(held.ownerAuthHold.code, OWNER_AUTH_HOLD);
    assert.equal(held.remediationPlan.currentRound, 0);
    const replyPath = path.join(repliesRoot, consumed.job.replyStorageKey, 'remediation-reply.json');
    const prompt = readFileSync(path.join(rootDir, consumed.job.remediationWorker.promptPath), 'utf8');
    assert.equal(capturedEnv.REMEDIATION_REPLY_PATH, replyPath);
    assert.equal(capturedEnv.ADV_REPLY_DIR, path.dirname(replyPath));
    assert.equal(capturedEnv.HQ_ROOT, undefined);
    assert.equal(capturedEnv.LRQ_ID, consumed.job.replyStorageKey);
    assert.match(prompt, new RegExp(replyPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.doesNotMatch(prompt, /dispatch\/remediation-replies/);
    assert.match(prompt, /## Task constraints \(from the brief that created this PR\)/u);
    assert.match(prompt, /Keep the example heading exactly as written\./u);

    writeValidReply(replyPath, consumed.job);

    const reconciled = await reconcileFollowUpJob({
      rootDir,
      job: consumed.job,
      jobPath: consumed.jobPath,
      now: () => '2026-05-04T09:45:00.000Z',
      isWorkerRunning: () => false,
      resolvePRLifecycleImpl: async () => null,
      requestReviewRereviewImpl: () => ({
        triggered: true,
        status: 'pending',
        reason: 'review-status-reset',
        reviewRow: {
          repo: consumed.job.repo,
          pr_number: consumed.job.prNumber,
          pr_state: 'open',
          review_status: 'pending',
        },
      }),
      auditWorkspaceForContaminationImpl: async () => ({ suspect: [], error: null }),
      inspectRemediationCiRegressionImpl: async () => greenCiGate(),
      log: { warn: () => {}, error: () => {} },
    });

    assert.equal(reconciled.action, 'completed');
    assert.equal(reconciled.job.remediationReply.path, replyPath);
  });
});

for (const credential of ['unverified-service', 'short-service', 'short-owner-push']) {
  test(`local runtime holds ${credential} before model auth and refunds the claimed round`, async () => {
    const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-local-hold-'));
    await withLocalReplyEnv(rootDir, async () => {
      _resetReviewerTokenRefreshClockForTest();
      const minTokenLifetimeMs = 22 * 60 * 1000;
      const repo = credential === 'short-owner-push' ? 'alternate-org/project' : 'laceyenterprises/agent-os';
      process.env.FOLLOW_UP_GH_AUTH_VIA_BROKER = 'true';
      if (credential === 'short-service') {
        process.env.GHA_ADAPTER_BIN = fixtureAdapterBin;
        const refreshed = await refreshFollowUpGithubToken({
          env: process.env,
          repo, minTokenLifetimeMs, log: {},
          execFileImpl: tokenFixture(async () => ({
            provider: 'github-app-merge-agent', access_token: 'short-service-token',
            expires_at: new Date(Date.now() + minTokenLifetimeMs - 1000).toISOString(),
            metadata: { app_id: '123', installation_id: '456' },
          })),
        });
        assert.equal(refreshed.refreshed, true);
        assert.equal(process.env.GH_TOKEN, 'short-service-token');
      }
      const pushRoute = credential === 'short-owner-push' ? {
        expiresAtMs: Date.now() + minTokenLifetimeMs - 1000, capability: 'contents:write (codex)',
      } : null;
      let authCalls = 0;
      const runtime = createRemediationRuntime({
        env: process.env, minTokenLifetimeMs,
        prepareLocalModelAuth: async () => { authCalls++; },
        spawnImpl: () => assert.fail('unsafe local handoff must not spawn'),
      });
      await assert.rejects(runtime.run({
        mode: 'local', role: { workerClass: 'codex' }, repo, ownerPushRoute: pushRoute,
      }), { code: OWNER_AUTH_HOLD, reason: 'local worker token lifetime cannot cover handoff' });
      assert.equal(authCalls, 0);

      const created = createFollowUpJob({
        branch: 'fixture/remediation', rootDir, repo, prNumber: 429,
        reviewerModel: 'gemini', reviewerRole: 'gemini-reviewer', builderTag: 'claude-code',
        reviewBody: '## Summary\nFix the finding.\n\n## Verdict\nRequest changes',
        reviewPostedAt: '2026-05-04T08:00:00.000Z', critical: false,
      });
      const drained = await consumeFollowUpJobsUntilCapacity({
        rootDir, maxConcurrent: 1, minTokenLifetimeMs,
        promptTemplate: 'Reply path: ${REPLY_PATH}',
        selectRemediationReadRouteImpl: async () => pushRoute ? {
          ghEnv: process.env, gitEnv: process.env, run: operation => operation(),
        } : null,
        credentialBrokerReadyImpl: async () => ({ ready: true }),
        execFileSyncImpl: serviceFixtureExec, guardStackedBaseImpl: async () => null,
        execFileImpl: async (command, args) => {
          if (command === 'bash') return { stdout: JSON.stringify({
            token: 'short-owner-push', expires_at: new Date(pushRoute.expiresAtMs).toISOString(),
          }) };
          if (command === 'git' && args[0] === 'clone') {
            mkdirSync(path.join(args.at(-1), '.git'), { recursive: true });
          }
          if (command === 'gh' && args[0] === 'api' && /\/pulls\//.test(args[1])) {
            return { stdout: JSON.stringify({
              base: { ref: 'main' }, head: { ref: 'remediation-head', repo: { full_name: repo } },
            }), stderr: '' };
          }
          return { stdout: '', stderr: '' };
        },
        spawnImpl: () => assert.fail('held job must not spawn'),
        log: {},
      });
      assert.equal(drained.spawned, 0);
      const held = readFollowUpJob(created.jobPath);
      assert.equal(held.status, 'pending');
      assert.equal(held.ownerAuthHold.code, OWNER_AUTH_HOLD);
      assert.equal(held.ownerAuthHold.reason, 'local worker token lifetime cannot cover handoff');
      assert.equal(held.remediationPlan.currentRound, 0);
      _resetReviewerTokenRefreshClockForTest();
    });
  });
}

test('local runtime rechecks the push lifetime after model auth before spawning', async () => {
  const minTokenLifetimeMs = 22 * 60 * 1000;
  const ownerPushRoute = {
    expiresAtMs: Date.now() + 60 * 60 * 1000, capability: 'contents:write (codex)',
  };
  let authCalls = 0;
  const runtime = createRemediationRuntime({
    minTokenLifetimeMs, ensureWorkerRegistryReadyImpl: async () => {},
    prepareLocalModelAuth: async () => {
      authCalls++;
      ownerPushRoute.expiresAtMs = Date.now() + minTokenLifetimeMs;
    },
    spawnImpl: () => assert.fail('expired-during-auth token must not spawn'),
  });
  await assert.rejects(runtime.run({
    mode: 'local', role: { workerClass: 'codex' }, repo: 'alternate-org/project', ownerPushRoute,
    modelResolution: { resolvedModel: 'fixture-model' },
  }), { code: OWNER_AUTH_HOLD });
  assert.equal(authCalls, 1);
});
