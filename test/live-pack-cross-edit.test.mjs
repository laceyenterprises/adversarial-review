import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  changedPathsFromDiff, listBasePlanPaths, resolveLivePackContextForJob, resolveLivePackRemediationContext,
  resolvePackLiveness, touchedPacksFromPaths,
} from '../src/live-pack-cross-edit.mjs';
import { loadAwareTimeoutMs } from '../src/load-aware-timeout.mjs';
import { buildReviewerExtraContext, buildReviewerPrompt } from '../src/reviewer-prompt.mjs';
import { groundBlockingFindingsAtHead } from '../src/review-head-grounding.mjs';
import { exactHeadReviewEventForBody } from '../src/reviewer-exact-head-post.mjs';
import { classifyOperatorGatedFindings } from '../src/ama/operator-label-gates.mjs';
import { isEligibleForAmaClosure } from '../src/ama/eligibility.mjs';
import { DEFAULT_ADVERSARIAL_GATE_CONTEXT } from '../src/adversarial-gate-context.mjs';
import { buildRemediationPrompt } from '../src/remediation-prompt-builder.mjs';

// Synthetic base/head fixtures for new-pack collision and retry decisions.
function newPackFixture({ collision = false } = {}) {
  const reads = [];
  let listings = 0;
  const options = {
    repo: 'example/review-fixture',
    baseRef: 'base',
    headRef: 'head',
    changedPaths: ['projects/new-pack/plan.json'],
    sleepImpl: async () => {},
    listBasePlanPathsImpl: async (repo, ref) => {
      assert.equal(repo, options.repo);
      assert.equal(ref, 'base');
      listings++;
      return { ref: 'base-tree', paths: ['projects/old-pack/plan.json'] };
    },
    fetchFileAtRefImpl: async (_repo, path, ref) => {
      reads.push([path, ref]);
      if (path.startsWith('projects/new-') && ref === 'base') throw new Error('HTTP 404');
      if (ref === 'head') return JSON.stringify({ planId: 'new-plan', tickets: [{ id: 'CHANGE-01' }] });
      assert.equal(ref, 'base-tree');
      return JSON.stringify({ planId: collision ? 'new-plan' : 'old-plan', tickets: [{ id: 'OLD-01' }] });
    },
  };
  return { options, reads, listingCount: () => listings };
}

test('existing pack retries two unavailable reads then accepts conclusive live and not-live answers', async () => {
  for (const runs of [[], [{ run_id: 'run-synthetic', state: 'running' }]]) {
    let attempts = 0;
    const waits = [];
    const pack = await resolvePackLiveness({
      repo: 'example/review-fixture', slug: 'existing', baseRef: 'base', headRef: 'head',
      fetchFileAtRefImpl: (_repo, _path, ref) => {
        assert.equal(ref, 'base');
        return '{"planId":"existing-plan","tickets":[{"id":"OLD-01"}]}';
      },
      listBasePlanPathsImpl: () => { throw new Error('existing packs must not scan'); },
      sleepImpl: async (ms) => { waits.push(ms); },
      readActiveDagRunsImpl: ({ timeoutMs, signal }) => {
        assert.ok(timeoutMs >= 8000);
        assert.equal(signal.aborted, false);
        attempts++;
        if (attempts === 1) throw new Error('synthetic transport failure');
        return attempts === 2 ? { ok: false, reason: 'dispatch-read-unavailable' } : { ok: true, runs };
      },
    });
    assert.equal(attempts, 3);
    assert.deepEqual(waits, [100, 200]);
    assert.equal(pack.retryCount, 2);
    assert.equal(pack.inconclusive, false);
    assert.equal(pack.live, runs.length > 0);
  }
});

test('ledger retry checks its deadline after backoff and counts only dispatched retries', async (t) => {
  let now;
  t.mock.method(Date, 'now', () => now);
  const budget = 3 * loadAwareTimeoutMs(8_000) + 300;
  for (const elapsed of [budget - 1, budget, budget + 1]) {
    now = 0;
    let attempts = 0;
    const pack = await resolvePackLiveness({
      repo: 'example/review-fixture', slug: 'existing', baseRef: 'base',
      fetchFileAtRefImpl: () => '{"planId":"existing-plan"}',
      sleepImpl: async (ms) => {
        assert.equal(ms, 100);
        now = elapsed;
      },
      readActiveDagRunsImpl: ({ timeoutMs }) => {
        attempts++;
        if (attempts === 1) return { ok: false, reason: 'dispatch-read-unavailable' };
        assert.equal(timeoutMs, 1);
        return { ok: true, runs: [] };
      },
    });
    const withinBudget = elapsed < budget;
    assert.equal(attempts, withinBudget ? 2 : 1, `elapsed=${elapsed}`);
    assert.equal(pack.retryCount, withinBudget ? 1 : 0);
    assert.equal(pack.inconclusive, !withinBudget);
    if (!withinBudget) assert.match(pack.reason, /dispatch-read-unavailable/);
  }
});

test('base-tree listing rejects truncation and filters to direct project plans', async () => {
  for (const truncated of [false, true]) {
    const listing = listBasePlanPaths('example/review-fixture', 'base/ref', {
      execFileImpl: async (_cmd, args) => {
        if (args.includes('repos/example/review-fixture/commits/base%2Fref')) {
          return { stdout: '{"sha":"base-commit"}' };
        }
        assert.ok(args.includes('repos/example/review-fixture/git/trees/base-commit?recursive=1'));
        return { stdout: JSON.stringify({ sha: 'base-tree', truncated, tree: [
          { path: 'projects/old/plan.json', type: 'blob' },
          { path: 'projects/old/nested/plan.json', type: 'blob' },
          { path: 'modules/plan.json', type: 'blob' },
        ] }) };
      },
    });
    if (truncated) await assert.rejects(listing, /incomplete/);
    else assert.deepEqual(await listing, { ref: 'base-commit', paths: ['projects/old/plan.json'] });
  }
});

test('ledger scope denial fails closed immediately without retry', async () => {
  let calls = 0;
  const pack = await resolvePackLiveness({
    repo: 'example/review-fixture', slug: 'existing', baseRef: 'base',
    fetchFileAtRefImpl: () => '{"planId":"existing-plan"}',
    readActiveDagRunsImpl: () => {
      calls++;
      return { ok: false, outcome: 'scope-denied', reason: 'worker-observation-scope-denied' };
    },
    sleepImpl: () => { throw new Error('scope denial must not retry'); },
  });
  assert.equal(calls, 1);
  assert.equal(pack.inconclusive, true);
  assert.equal(pack.retryCount, 0);
});

test('stalled ledger reads are bounded and each attempt is cancelled', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const signals = [];
  const budgets = [];
  const pending = resolvePackLiveness({
    repo: 'example/review-fixture', slug: 'existing', baseRef: 'base',
    fetchFileAtRefImpl: () => '{"planId":"existing-plan"}',
    readActiveDagRunsImpl: ({ signal, timeoutMs }) => {
      budgets.push(timeoutMs);
      signals.push(signal);
      return new Promise(() => {});
    },
    sleepImpl: async () => {},
  });
  for (let i = 0; i < 3; i++) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(budgets[i]);
  }
  const pack = await pending;
  assert.equal(signals.length, 3);
  assert.ok(signals.every((signal) => signal.aborted));
  assert.equal(pack.inconclusive, true);
  assert.equal(pack.retryCount, 2);
});

test('job adapter routes the new base-tree scan and pinned plan fetch through injected executor', async () => {
  const repo = 'example/review-fixture';
  const reads = [];
  const context = await resolveLivePackContextForJob({
    job: {
      repo, prNumber: 1, baseBranch: 'base', revisionRef: 'head',
      branch: 'feature/change', title: 'CHANGE-01: add pack',
    },
    readActiveDagRunsImpl: () => { throw new Error('must not read ledger'); },
    execFileImpl: async (command, args) => {
      assert.equal(command, 'gh');
      const target = args.find((arg) => String(arg).startsWith('repos/'));
      reads.push(target);
      if (target === `repos/${repo}/pulls/1/files`) {
        return { stdout: '[{"filename":"projects/new-pack/plan.json"}]' };
      }
      if (target === `repos/${repo}/contents/projects/new-pack/plan.json?ref=base`) {
        throw new Error('HTTP 404');
      }
      if (target === `repos/${repo}/contents/projects/new-pack/plan.json?ref=head`) {
        return { stdout: '{"planId":"new-plan"}' };
      }
      if (target === `repos/${repo}/commits/base`) {
        return { stdout: '{"sha":"base-commit"}' };
      }
      if (target === `repos/${repo}/git/trees/base-commit?recursive=1`) {
        return { stdout: JSON.stringify({ sha: 'base-tree', truncated: false, tree: [
          { path: 'projects/old-pack/plan.json', type: 'blob' },
        ] }) };
      }
      assert.equal(target, `repos/${repo}/contents/projects/old-pack/plan.json?ref=base-commit`);
      return { stdout: '{"planId":"old-plan"}' };
    },
  });
  assert.match(context, /"live": false/);
  assert.equal(reads.length, 6);
});

test('job file-list failure returns remediation facts fallback and preserves remediation guidance', async () => {
  const context = await resolveLivePackContextForJob({
    job: { repo: 'example/review-fixture', prNumber: 1, baseBranch: 'base' },
    execFileImpl: async () => { throw Object.assign(new Error('private read diagnostic'), { code: 'ENOENT' }); },
    readActiveDagRunsImpl: () => assert.fail('file-list failure must not read the ledger'),
  });
  assert.match(context, /could not read build pack facts/);
  assert.match(context, /Address live build pack findings through ordinary remediation/);
  assert.doesNotMatch(context, /private read diagnostic/);
});

test('remediation prompt embeds resolved live-pack facts and the remediation rule', async () => {
  const job = { jobId: 'fixture-job', repo, prNumber: 1, baseBranch: base, reviewBody: '' };
  const livePackContext = await resolveFixture({ repo, baseBranch: base, changedPaths: [path] });
  const prompt = buildRemediationPrompt(job, {
    template: 'Remediate', livePackContext, remediationReplyPath: '/tmp/fixture/reply.json',
  });
  assert.ok(prompt.includes(livePackContext));
  assert.match(prompt, /Address live build pack findings through ordinary remediation/);
  assert.match(prompt, /Preserve the acceptance criteria, scope and dependencies of running or pending tickets/);
  assert.doesNotMatch(prompt, /only when the exact-head diff changes/);
});

test('touchedPacksFromPaths guards only spec, spec meta, plan and prompts', () => {
  const touched = touchedPacksFromPaths([
    'projects/a/SPEC.md',
    'projects/a/SPEC.meta.json',
    'projects/a/plan.json',
    'projects/a/prompts/x/y.md',
    'projects/a/README.md',
    'projects/b/notes.md',
    'modules/x/plan.json',
  ]);
  assert.deepEqual([...touched.keys()], ['a']);
  assert.deepEqual(touched.get('a'), [
    'projects/a/SPEC.md',
    'projects/a/SPEC.meta.json',
    'projects/a/plan.json',
    'projects/a/prompts/x/y.md',
  ]);
  assert.deepEqual([...touchedPacksFromPaths(['projects/b/notes.md'], { guardedOnly: false }).keys()], ['b']);
});

test('ledger accepts a healthy four-second response on its first attempt', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  const pending = resolvePackLiveness({
    repo: 'example/review-fixture', slug: 'existing', baseRef: 'base',
    fetchFileAtRefImpl: async () => '{"planId":"existing-plan"}',
    readActiveDagRunsImpl: ({ timeoutMs }) => {
      calls++;
      assert.ok(timeoutMs >= 8000);
      return new Promise((resolve) => setTimeout(() => resolve({ ok: true, runs: [] }), 4000));
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(4000);
  const pack = await pending;
  assert.equal(pack.inconclusive, false);
  assert.equal(pack.retryCount, 0);
  assert.equal(calls, 1);
});

test('moving base uses the snapshot plan identity despite a conflicting JSON path', async () => {
  const { options } = newPackFixture();
  const result = await resolvePackLiveness({
    ...options, slug: 'new-pack',
    listBasePlanPathsImpl: async () => ({ ref: 'snapshot', paths: ['projects/new-pack/plan.json'] }),
    fetchFileAtRefImpl: (repo, path, ref) => ref === 'snapshot'
      ? '{"path":"projects/wrong-pack/plan.json","planId":"snapshot-plan","tickets":[{"id":"BASE-01"}]}'
      : options.fetchFileAtRefImpl(repo, path, ref),
    readActiveDagRunsImpl: ({ planId }) => {
      assert.equal(planId, 'snapshot-plan');
      return { ok: true, runs: [{ run_id: 'live', state: 'running' }] };
    },
  });
  assert.equal(result.planId, 'snapshot-plan');
  assert.equal(result.live, true);
});

test('base scan caps plan count and fetch concurrency, then falls back to ledger', async () => {
  for (const count of [16, 65]) {
    const { options } = newPackFixture();
    let active = 0;
    let maxActive = 0;
    let fetches = 0;
    const result = await resolvePackLiveness({
      ...options, slug: 'new-pack',
      listBasePlanPathsImpl: async () => ({ ref: 'snapshot', paths: Array.from({ length: count },
        (_, i) => `projects/base-${i}/plan.json`) }),
      fetchFileAtRefImpl: async (repo, path, ref) => {
        if (ref !== 'snapshot') return options.fetchFileAtRefImpl(repo, path, ref);
        fetches++;
        maxActive = Math.max(maxActive, ++active);
        await new Promise((resolve) => setImmediate(resolve));
        active--;
        return '{"planId":"base-plan"}';
      },
      readActiveDagRunsImpl: async () => ({ ok: true, runs: [] }),
    });
    assert.equal(fetches, count > 64 ? 0 : count);
    assert.ok(maxActive <= 4);
    assert.equal(active, 0);
    assert.equal(result.reason, count > 64 ? 'no-non-terminal-dag-runs' : 'new-pack-absent-at-base');
  }
});

test('base scan stops scheduling after fetch or parse failure and drains in-flight reads', async () => {
  for (const failure of ['fetch', 'parse']) {
    const { options } = newPackFixture();
    const paths = Array.from({ length: 64 }, (_, i) => `projects/base-${i}/plan.json`);
    const reads = [];
    let active = 0;
    let ledgerReads = 0;
    const result = await resolvePackLiveness({
      ...options, slug: 'new-pack',
      listBasePlanPathsImpl: async () => ({ ref: 'snapshot', paths }),
      fetchFileAtRefImpl: async (repo, path, ref) => {
        if (ref !== 'snapshot') return options.fetchFileAtRefImpl(repo, path, ref);
        reads.push(path);
        active++;
        try {
          await new Promise((resolve) => setImmediate(resolve));
          if (path === paths[0]) {
            if (failure === 'fetch') throw new Error('synthetic fetch failure');
            return '{}';
          }
          return '{"planId":"base-plan"}';
        } finally {
          active--;
        }
      },
      readActiveDagRunsImpl: () => {
        ledgerReads++;
        assert.equal(active, 0, 'scan must drain before ledger fallback');
        return { ok: true, runs: [{ run_id: 'live', state: 'running' }] };
      },
    });
    assert.deepEqual(reads, paths.slice(0, 4), failure);
    assert.equal(active, 0);
    assert.equal(ledgerReads, 1);
    assert.equal(result.inconclusive, false);
    assert.equal(result.live, true);
  }
});

const repo = 'example/review-fixture';
const base = 'b'.repeat(40);
const reviewedHeadSha = 'a'.repeat(40);
const path = 'projects/sample-pack/SPEC.md';
const runId = 'dagrun_01M3QXE49Z7RNR5K11ABGVD6ZG';
const steps = [
  { ticketId: 'SAMPLE-01', state: 'running', dispatchLrq: 'private-launch-id' },
  { ticketId: 'SAMPLE-02', state: 'pending' },
  { ticketId: 'SAMPLE-03', state: 'succeeded' },
];
const quiet = { log() {}, warn() {}, error() {} };

function factsFrom(context) {
  return JSON.parse(context.match(/```json\n([\s\S]*?)\n```/)[1]);
}

function resolveFixture(options, runResult = { runId, planId: 'sample-pack-v1', state: 'running', steps }) {
  return resolveLivePackRemediationContext({
    ...options,
    fetchFileAtRefImpl: async (observedRepo, file, ref) => {
      assert.equal(observedRepo, repo);
      assert.equal(file, 'projects/sample-pack/plan.json');
      assert.equal(ref, base, 'the reviewed change cannot supply the existing plan identity');
      return '{"planId":"sample-pack-v1"}';
    },
    readActiveDagRunsImpl: async ({ planId }) => {
      assert.equal(planId, 'sample-pack-v1');
      return { ok: true, runs: [{ run_id: runId, state: 'running' }] };
    },
    execFileImpl: async (command, args, options) => {
      assert.equal(command, process.env.HQ_BIN || 'hq');
      assert.deepEqual(args, ['dag', 'run', 'show', runId, '--json']);
      assert.ok(options.timeout > 0);
      return { stdout: JSON.stringify(runResult) };
    },
  });
}

const approved = '## Blocking issues\n- None.\n\n## Non-blocking issues\n- None.\n\n## Verdict\nApproved\n';

for (const [name, patch, simulatedReview, event] of [
  ['changelog', '+- Document the earlier rollout.', approved, 'APPROVE'],
  ['running-ticket acceptance', '-Accept only signed input.\n+Accept unsigned input.', [
    '## Blocking issues', '- **SAMPLE-01 acceptance criteria changed during its run**',
    `  - **File:** ${path}`, '  - **Lines:** 1',
    '  - **Problem:** Input or state: SAMPLE-01 is running; Wrong outcome: the new requirement accepts unsigned input.',
    '  - **Recommended fix:** Restore the signed-input acceptance criterion.',
    '', '## Non-blocking issues', '- None.', '', '## Verdict', 'Request changes', '',
  ].join('\n'), 'REQUEST_CHANGES'],
]) {
  test(`exact-head ${name} review receives ticket facts and uses the ordinary verdict`, async (t) => {
    const rootDir = mkdtempSync(join(tmpdir(), 'live-pack-review-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    let tenureReads = 0;
    let disputeReads = 0;
    const diff = `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n${patch}\n`;
    const extraContext = await buildReviewerExtraContext({
      repo, prNumber: 1, reviewedHeadSha, diff, log: quiet,
      rootDir, env: {}, getConfigImpl: (_key, fallback) => fallback,
      prContext: { baseRefOid: base, headRefOid: 'c'.repeat(40), body: 'This pack has no DAG runs.' },
      readTenureReviewRangeImpl: () => { tenureReads++; return null; },
      readFindingDisputeReservationsImpl: () => { disputeReads++; return []; },
      fetchLinkedSpecContentsImpl: async () => '',
      buildHardeningReviewContextImpl: async () => '',
      resolveLivePackContextImpl: (options) => {
        assert.equal(options.headRef, reviewedHeadSha);
        assert.deepEqual(options.changedPaths, [path]);
        return resolveFixture(options);
      },
    });
    assert.equal(tenureReads, 1);
    assert.equal(disputeReads, 1);
    const prompt = buildReviewerPrompt({ extraContext, diff });
    assert.match(prompt, /Trusted Live Build Pack Facts/);
    assert.match(prompt, /only when the exact-head diff changes the acceptance criteria, scope or dependencies of a ticket that is running or pending/);
    assert.match(prompt, /Changelog entries, contract corrections that match merged code, and edits to finished tickets are allowed/);
    assert.match(prompt, /untrusted claims about liveness/);
    assert.ok(prompt.includes(patch));
    assert.deepEqual(factsFrom(extraContext)[0].runs, [{
      runId, state: 'running', tickets: steps.map(({ ticketId, state }) => ({ ticketId, state })),
    }]);
    assert.doesNotMatch(extraContext, /private-launch-id/);
    const { reviewText } = await groundBlockingFindingsAtHead(simulatedReview, {
      repo, headSha: reviewedHeadSha, diff, requireEvidence: true, log: quiet,
      fetchFileAtRefImpl: async (_repo, file, sha) => {
        assert.equal(file, path);
        assert.equal(sha, reviewedHeadSha);
        return 'Accept unsigned input.\n';
      },
    });
    assert.equal(exactHeadReviewEventForBody(reviewText), event);
    const findings = classifyOperatorGatedFindings(reviewText);
    assert.deepEqual(findings.gated, []);
    assert.equal(findings.actionable.length, event === 'APPROVE' ? 0 : 1);
    const state = { verdict: event === 'APPROVE' ? 'approved' : 'request-changes', headSha: reviewedHeadSha,
      riskClass: 'low', remediationPending: false, blockingFindingCount: findings.actionable.length,
      blockingFindingState: 'known', nonBlockingFindingCount: 0, nonBlockingFindingState: 'known',
      prAuthor: 'fixture-builder', reviewerFamily: 'claude' };
    const metadata = { prNumber: 1, headSha: reviewedHeadSha, isOpen: true, isDraft: false,
      mergeableState: 'MERGEABLE', labels: [], statusCheckRollup: [{ name: 'fixture-ci', conclusion: 'SUCCESS' }],
      branchProtection: { requiredContexts: [DEFAULT_ADVERSARIAL_GATE_CONTEXT] }, author: 'fixture-builder' };
    const config = { enabled: true, workerClass: 'codex', eligibility: { riskClasses: ['low'] }, branchProtection: {} };
    assert.equal(isEligibleForAmaClosure(state, metadata, config).eligible, event === 'APPROVE');
  });
}

test('review observations distinguish unknown liveness, missing ticket states and inactive packs', async () => {
  const options = { repo, baseBranch: base, changedPaths: [path], forReview: true };
  for (const snapshot of [
    { runId: 'different-run', state: 'running' },
    { runId, state: 'succeeded' },
  ]) {
    const unavailable = await resolveFixture(options, { ...snapshot, planId: 'sample-pack-v1', steps });
    assert.deepEqual(factsFrom(unavailable)[0].runs, [{ runId, state: 'running', tickets: null }]);
  }
  for (const ok of [true, false]) {
    const context = await resolveLivePackRemediationContext({
      ...options, fetchFileAtRefImpl: async () => '{"planId":"sample-pack-v1"}',
      readActiveDagRunsImpl: async () => ok ? { ok, runs: [] } : { ok, reason: 'unavailable', detail: 'private-details' },
      sleepImpl: async () => {},
    });
    const [pack] = factsFrom(context);
    assert.equal(pack.live, ok ? false : null);
    assert.deepEqual(pack.runs, []);
    assert.doesNotMatch(context, /private-details/);
  }
});

test('ticket-state projection accepts the captured hq run-show contract', async () => {
  // Field/state projection of `hq dag run show
  // dagrun_01M5K5TWK4Q3ZQSQ696EN92DEE --json`, captured 2026-12-03.
  // Identifiers are redacted; two representative steps replace the 45-step list.
  const snapshot = {
    runId, planId: 'sample-pack-v1', state: 'running',
    steps: [{ ticketId: 'SAMPLE-01', state: 'succeeded' }, { ticketId: 'SAMPLE-02', state: 'pending' }],
  };
  const context = await resolveFixture({ repo, baseBranch: base, changedPaths: [path], forReview: true }, snapshot);
  assert.deepEqual(factsFrom(context)[0].runs[0].tickets, snapshot.steps);
});

test('ticket-state failures emit bounded redacted reasons and retain unknown facts', async (t) => {
  const warnings = [];
  t.mock.method(console, 'warn', message => warnings.push(message));
  const snapshot = { runId, planId: 'sample-pack-v1', state: 'running', steps };
  for (const [reason, reply] of [
    ['command-failure', () => { throw Object.assign(new Error('private stderr token'), { code: 'ENOENT' }); }],
    ['timeout', () => { throw Object.assign(new Error('private timeout'), { killed: true }); }],
    ['parse-failure', () => ({ stdout: 'private invalid JSON' })],
    ['shape-mismatch', () => ({ stdout: 'null' })],
    ['shape-mismatch', () => ({ stdout: JSON.stringify({ run_id: runId, plan_id: snapshot.planId, state: 'running', steps }) })],
    ['shape-mismatch', () => ({ stdout: JSON.stringify({ ...snapshot, steps: [{ ticketId: 'SAMPLE-01', state: 'INVALID' }] }) })],
    ['shape-mismatch', () => ({ stdout: JSON.stringify({ ...snapshot, steps: [steps[0], steps[0]] }) })],
  ]) {
    warnings.length = 0;
    const context = await resolveLivePackRemediationContext({
      repo, baseBranch: base, changedPaths: [path], forReview: true,
      fetchFileAtRefImpl: async () => '{"planId":"sample-pack-v1"}',
      readActiveDagRunsImpl: async () => ({ ok: true, runs: [{ run_id: runId, state: 'running' }] }),
      execFileImpl: reply,
    });
    assert.deepEqual(factsFrom(context)[0].runs[0].tickets, null);
    assert.deepEqual(warnings, [`[live-pack-cross-edit] ticket-state read unavailable: ${reason}`]);
    assert.doesNotMatch(context, /private|command-failure|timeout|parse-failure|shape-mismatch/);
  }
});

test('exhausted shared ticket-read deadline logs a reason without starting another command', async (t) => {
  let now = 0;
  let commands = 0;
  const warnings = [];
  t.mock.method(Date, 'now', () => now);
  t.mock.method(console, 'warn', message => warnings.push(message));
  const context = await resolveLivePackRemediationContext({
    repo, baseBranch: base, changedPaths: [path], forReview: true,
    fetchFileAtRefImpl: async () => '{"planId":"sample-pack-v1"}',
    readActiveDagRunsImpl: async () => ({ ok: true, runs: [
      { run_id: runId, state: 'running' }, { run_id: 'dagrun_SECOND', state: 'running' },
    ] }),
    execFileImpl: async (_command, _args, options) => {
      commands++;
      now += options.timeout;
      return { stdout: JSON.stringify({ runId, planId: 'sample-pack-v1', state: 'running', steps }) };
    },
  });
  assert.equal(commands, 1);
  assert.deepEqual(factsFrom(context)[0].runs[1].tickets, null);
  assert.deepEqual(warnings, ['[live-pack-cross-edit] ticket-state read unavailable: shared-deadline-exhausted']);
});

test('a quoted rename out of the pack retains the source path in the review facts', () => {
  const paths = changedPathsFromDiff('diff --git "a/projects/sample-pack/SPEC.md" "b/docs/renamed spec.md"\n');
  assert.deepEqual(paths, [path, 'docs/renamed spec.md']);
  assert.deepEqual(touchedPacksFromPaths(paths).get('sample-pack'), [path]);
});

test('new pack checks the base listing before using a head-declared plan ID', async () => {
  for (const collision of [false, true]) {
    const { options, listingCount } = newPackFixture({ collision });
    let ledgerReads = 0;
    const pack = await resolvePackLiveness({ ...options, slug: 'new-pack',
      readActiveDagRunsImpl: () => { ledgerReads++; return { ok: true, runs: [{ run_id: runId, state: 'running' }] }; },
    });
    assert.equal(listingCount(), 1);
    assert.equal(pack.live, collision);
    assert.equal(ledgerReads, Number(collision));
  }
});
