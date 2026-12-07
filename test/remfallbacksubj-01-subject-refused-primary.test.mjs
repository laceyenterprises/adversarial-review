import './helpers/registry-session-fixture.mjs';
import './helpers/load-aware-timeout-fixture.mjs';
import './helpers/rate-limit-state-isolation.mjs';
// REMFALLBACKSUBJ-01: a primary remediator refused for the subject (for
// example `builder-cannot-remediate-own-pr` on a recovered [codex] build) used
// to hold before a single fallback was evaluated. The refused primary is now
// treated as capped: its unrefused fallbacks are walked under the existing
// quota, mode and next-round reviewer rules. Synthetic and offline.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsExt from 'fs-ext';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { archiveStoppedFollowUpJobs, claimNextFollowUpJob, createFollowUpJob, getFollowUpJobDir, listInProgressFollowUpJobs, markFollowUpJobStopped, readFollowUpJob, stopFollowUpJob, writeFollowUpJob } from '../src/follow-up-jobs.mjs';
import { consumeNextFollowUpJob } from '../src/follow-up-remediation.mjs';
import { sweepStuckInProgressClaims } from '../src/follow-up-stuck-claim-sweep.mjs';
import { main as retriggerRemediation } from '../src/retrigger-remediation.mjs';
import { holdClaimedJobForCappedRemediator } from '../src/remediation-claimed-requeue.mjs';
import {
  remediatorFallbackAudit,
  resolveClaimedRemediatorRouting,
  resolveRemediationWorkerClassWithFallback,
} from '../src/remediation-worker-class-fallback.mjs';

const NOW = Date.parse('2026-12-05T12:00:00.000Z');
const HERMETIC = { topPath: '/dev/null' };
const OPENAI_OK = { provider: 'openai', authPath: 'oauth', state: 'ok' };
const ANTHROPIC_OK = { provider: 'anthropic', authPath: 'oauth', state: 'ok' };
const GOOGLE_OK = { provider: 'google', authPath: 'agy', state: 'ok' };
const GOOGLE_CAPPED = { provider: 'google', authPath: 'agy', state: 'exhausted' };
const GROK_ENABLED = { AGENT_OS_GROK_ENABLED: 'true', AGENT_OS_GROK_REMEDIATOR_ENABLED: 'true' };
const OWN_PR = 'builder-cannot-remediate-own-pr';
const FALLBACK_RESET = '2026-12-05T12:20:00.000Z';
const PRIMARY_RESET = '2026-12-05T12:05:00.000Z';
const CLAUDE_PERSONAL_RESET = '2026-12-05T12:45:00.000Z';
const CLAUDE_ACCOUNTS_CAPPED = [
  { ...ANTHROPIC_OK, state: 'exhausted', resetAtUtc: CLAUDE_PERSONAL_RESET },
  { ...ANTHROPIC_OK, authPath: 'oauth-corp', state: 'exhausted', resetAtUtc: FALLBACK_RESET },
];
const OPENAI_CAPPED = { ...OPENAI_OK, state: 'exhausted', resetAtUtc: PRIMARY_RESET };

const fleet = (rows) => async () => ({ stdout: JSON.stringify({ providerStatuses: rows }) });
const recoveredCodexJob = () => ({
  jobId: 'synthetic-pr-12', repo: 'example/service', prNumber: 12, domainId: 'code-pr',
  builderTag: 'codex', reviewerModel: 'claude',
  builderTagRecovery: { previousTag: null, observedAt: '2026-12-05T11:00:00.000Z', evidence: {} },
  remediationPlan: { currentRound: 1, maxRounds: 3, rounds: [] },
});

function resolve({ job = recoveredCodexJob(), rows = [OPENAI_OK, ANTHROPIC_OK, GOOGLE_OK],
  fallbackWorkerClasses = ['remediator-codex-corp', 'gemini'], reviewerModels = ['claude'], ...rest } = {}) {
  return resolveRemediationWorkerClassWithFallback({
    primary: 'codex', codexAccountPolicy: 'corporate-first', fallbackWorkerClasses, job, reviewerModels,
    nowMs: NOW, env: { AGENT_OS_CONFIG_PATH: '/dev/null' }, ...HERMETIC,
    ensureWorkerRegistryReadyImpl: async () => true, selectAccountImpl: async () => null,
    modelForClass: () => 'synthetic-model', execFileImpl: fleet(rows), ...rest,
  });
}

test('a refused codex primary walks past the refused corporate twin to the first runnable fallback', async () => {
  const result = await resolve();
  assert.equal(result.workerClass, 'gemini');
  assert.equal(result.hold, false);
  assert.equal(result.fellBack, true);
  assert.equal(result.from, 'codex');
  assert.equal(result.to, 'gemini');
  assert.equal(result.capSource, OWN_PR);
  assert.deepEqual(result.skipped, [{ workerClass: 'remediator-codex-corp', reason: OWN_PR }]);
});

test('a held first fallback is skipped and the next unrefused fallback is selected', async () => {
  const result = await resolve({ rows: [OPENAI_OK, ANTHROPIC_OK, GOOGLE_CAPPED],
    fallbackWorkerClasses: ['remediator-codex-corp', 'gemini', 'claude-code'], reviewerModels: [] });
  assert.equal(result.workerClass, 'claude-code');
  assert.equal(result.fellBack, true);
  assert.equal(result.from, 'codex');
  assert.deepEqual(result.skipped.map(({ workerClass, reason }) => [workerClass, reason]), [
    ['remediator-codex-corp', OWN_PR], ['gemini', 'capped:provider-grounded']]);
});

test('the next-round reviewer rule still refuses a fallback after the primary is refused', async () => {
  // The live order [corporate twin, claude, codex] under a claude reviewer:
  // claude would review its own remediation, so nothing may run.
  const result = await resolve({ fallbackWorkerClasses: ['remediator-codex-corp', 'claude-code', 'codex'] });
  assert.equal(result.hold, true);
  assert.equal(result.workerClass, 'codex');
  assert.equal(result.reason, OWN_PR);
  assert.equal(result.holdUntil, undefined);
  assert.equal(result.capSource, OWN_PR);
  assert.deepEqual(result.skipped, [
    { workerClass: 'remediator-codex-corp', reason: OWN_PR },
    { workerClass: 'codex', reason: OWN_PR },
    { workerClass: 'claude-code', reason: 'reviews-next-round:claude' },
  ]);
});

test('every candidate refused holds with the primary reason before registry or fleet reads', async () => {
  const result = await resolve({ fallbackWorkerClasses: ['remediator-codex-corp', 'codex'],
    ensureWorkerRegistryReadyImpl: async () => assert.fail('must refuse before selection'),
    execFileImpl: async () => assert.fail('must refuse before fleet reads') });
  assert.deepEqual(result, { workerClass: 'codex', hold: true, fellBack: false, reason: OWN_PR, skipped: [
    { workerClass: 'remediator-codex-corp', reason: OWN_PR }, { workerClass: 'codex', reason: OWN_PR }] });
  const bare = await resolve({ fallbackWorkerClasses: [],
    ensureWorkerRegistryReadyImpl: async () => assert.fail('must refuse before selection') });
  assert.deepEqual(bare, { workerClass: 'codex', hold: true, fellBack: false, reason: OWN_PR });
});

test('unknown-builder-family refuses every class and still holds', async () => {
  const job = { ...recoveredCodexJob(), builderTag: null, builderTagRecovery: undefined };
  const result = await resolve({ job, fallbackWorkerClasses: ['remediator-codex-corp', 'gemini', 'claude-code'],
    ensureWorkerRegistryReadyImpl: async () => assert.fail('must refuse before selection') });
  assert.equal(result.hold, true);
  assert.equal(result.fellBack, false);
  assert.equal(result.reason, 'unknown-builder-family');
  assert.deepEqual(result.skipped.map(({ reason }) => reason), Array(3).fill('unknown-builder-family'));
});

function claimRouting({ job = recoveredCodexJob(), rows = [OPENAI_OK, ANTHROPIC_OK, GOOGLE_OK],
  fallbacks = 'remediator-codex-corp,gemini', warn = () => {}, remediationMode, env = {} } = {}) {
  return resolveClaimedRemediatorRouting({
    job, primary: 'codex', nowMs: NOW, ...HERMETIC, remediationMode,
    env: { AGENT_OS_CONFIG_PATH: '/dev/null', AGENT_OS_ROLES_REMEDIATOR_FALLBACK: fallbacks, ...env },
    ensureWorkerRegistryReadyImpl: async () => true, log: { warn },
    resolveImpl: (args) => resolveRemediationWorkerClassWithFallback({ ...args, reviewerModels: ['claude'],
      selectAccountImpl: async () => null, modelForClass: () => 'synthetic-model',
      execFileImpl: fleet(rows) }),
  });
}

test('the claim-time path keeps and attributes a fallback when the refused primary also has a quota reset and infrastructure refund', async () => {
  const warnings = [];
  const job = recoveredCodexJob();
  job.remediationPlan.retryHistory = [{
    round: 1,
    retryMetadata: { code: 'infrastructure-refund', harnessSpecific: true,
      workerClass: 'codex', reason: 'codex-tool-host-unavailable' },
  }];
  const routing = await claimRouting({ job, rows: [OPENAI_CAPPED, GOOGLE_OK], warn: line => warnings.push(line) });
  assert.equal(routing.workerClass, 'gemini');
  assert.equal(routing.hold, false);
  assert.equal(routing.reason, 'primary-grounded-fallback');
  assert.equal(remediatorFallbackAudit(routing).fallbackReason, OWN_PR);
  assert.equal(routing.resetAt, null);
  assert.ok(warnings.some((line) => /cap-fallback: routed=codex -> gemini \(routed remediator capped: builder-cannot-remediate-own-pr/.test(line)));
  assert.doesNotMatch(warnings.join('\n'), /resets/);
});

test('claim-time routing holds a capped fallback until its reset', async () => {
  const routing = await claimRouting({ rows: [OPENAI_CAPPED, { ...GOOGLE_CAPPED, resetAtUtc: FALLBACK_RESET }] });
  assert.equal(routing.hold, true);
  assert.equal(routing.workerClass, 'gemini');
  assert.equal(routing.reason, 'no-available-fallback');
  assert.equal(routing.holdUntil, FALLBACK_RESET);
  assert.equal(routing.resetAt, FALLBACK_RESET);
});

test('the earliest fallback reset controls the hold', async () => {
  const result = await resolve({ rows: [
    OPENAI_CAPPED, { ...GOOGLE_CAPPED, resetAtUtc: FALLBACK_RESET },
    { ...ANTHROPIC_OK, state: 'exhausted', resetAtUtc: '2026-12-05T12:40:00.000Z' },
  ], fallbackWorkerClasses: ['claude-code', 'gemini'], reviewerModels: [] });
  assert.equal(result.workerClass, 'gemini');
  assert.equal(result.holdUntil, FALLBACK_RESET);
});

test('Gemini retries at the earliest reset among its alternate reviewer accounts', async () => {
  const result = await resolve({ rows: [OPENAI_OK, GOOGLE_OK,
    { ...ANTHROPIC_OK, authPath: 'oauth-corp', state: 'exhausted', resetAtUtc: '2026-12-05T12:40:00.000Z' },
    { ...ANTHROPIC_OK, state: 'exhausted', resetAtUtc: FALLBACK_RESET }],
    fallbackWorkerClasses: ['gemini'], reviewerModels: ['gemini'] });
  assert.equal(result.reason, 'no-available-fallback');
  assert.equal(result.holdUntil, FALLBACK_RESET);
  assert.equal(result.timedRetry, true);
  assert.match(result.skipped[0].reason, /^reviews-next-round:gemini;no-alternate-reviewer:claude=capped:/);
});

test('claim-time routing preserves and logs a mode hold for a refused primary', async () => {
  const warnings = [];
  const routing = await claimRouting({ fallbacks: 'remediator-grok', remediationMode: 'local',
    env: GROK_ENABLED,
    warn: line => warnings.push(line) });
  assert.equal(routing.hold, true);
  assert.equal(routing.reason, 'remediation-lane-unrunnable-in-mode');
  assert.equal(routing.holdUntil, '2026-12-05T13:00:00.000Z');
  assert.deepEqual(routing.modeRefusals, [{ workerClass: 'remediator-grok', mode: 'local',
    reason: 'requires-account-bound-hq-dispatch' }]);
  assert.match(warnings.join('\n'), /remediator-grok refused in local mode.*hold \(remediation-lane-unrunnable-in-mode\)/);
});

test('claim-time routing retains the terminal subject refusal when only the reviewer can take over', async () => {
  const routing = await claimRouting({ fallbacks: 'remediator-codex-corp,claude-code' });
  assert.equal(routing.hold, true);
  assert.equal(routing.workerClass, 'codex');
  assert.equal(routing.reason, OWN_PR);
  assert.equal(routing.holdUntil, undefined);
  assert.deepEqual(routing.skipped.at(-1), { workerClass: 'claude-code', reason: 'reviews-next-round:claude' });
});

async function consumeRecoveredJob(t, { rows, fallbackWorkerClasses, reviewerModels = ['claude'], routingOptions, onResolvedRouting } = {}) {
  const rootDir = mkdtempSync(join(tmpdir(), 'remfallbacksubj-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  createFollowUpJob({ rootDir, repo: 'example/service', prNumber: 12, branch: 'synthetic/fix',
    builderTag: null, reviewerModel: 'claude', reviewBody: '## Verdict\nRequest changes' });
  const result = await consumeNextFollowUpJob({ rootDir, promptTemplate: 'synthetic',
    ensureWorkerRegistryReadyImpl: async () => {}, now: () => new Date(NOW).toISOString(),
    resolvePRLifecycleImpl: async () => ({ prState: 'open' }),
    readBuilderEvidenceImpl: async () => ({ title: '[codex] Synthetic fix' }),
    resolveRemediationWorkerClassImpl: async args => {
      const routing = await resolveRemediationWorkerClassWithFallback({
        ...args, primary: 'codex', fallbackWorkerClasses, reviewerModels, execFileImpl: fleet(rows),
        modelForClass: () => 'synthetic-model', ...routingOptions,
      });
      onResolvedRouting?.(rootDir);
      return routing;
    },
    spawnImpl: () => assert.fail('a held fallback must not spawn'), log: { log() {}, warn() {}, error() {} },
  });
  return { result, rootDir };
}

test('the daemon requeues a subject-refused primary on its capped fallback without charging the round', async t => {
  const { result, rootDir } = await consumeRecoveredJob(t, {
    rows: [OPENAI_CAPPED, { ...GOOGLE_CAPPED, resetAtUtc: FALLBACK_RESET }],
    fallbackWorkerClasses: ['remediator-codex-corp', 'gemini'],
  });
  assert.equal(result.reason, 'remediator-capped-hold');
  assert.equal(result.job.status, 'pending');
  assert.equal(result.job.remediationPlan.currentRound, 0);
  assert.equal(result.job.remediationPlan.retryAfter, FALLBACK_RESET);
  const retry = result.job.remediationPlan.retryHistory.at(-1).retryMetadata;
  assert.equal(retry.code, 'quota-exhausted');
  assert.equal(retry.workerClass, 'gemini');
  assert.equal(retry.providerResetAt, FALLBACK_RESET);
  const earlyClaim = claimNextFollowUpJob({ rootDir, claimedAt: PRIMARY_RESET,
    quotaHoldRevalidator: ({ harness }) => {
      assert.equal(harness, 'gemini');
      return { available: false };
    },
  });
  assert.equal(earlyClaim, null);
  const recovered = claimNextFollowUpJob({ rootDir, claimedAt: PRIMARY_RESET,
    quotaHoldRevalidator: ({ harness }) => {
      assert.equal(harness, 'gemini');
      return { available: true, lastGoodAt: PRIMARY_RESET };
    },
  });
  assert.equal(recovered.job.status, 'in_progress');
});

test('a mode-blocked Claude fallback stays terminal when Claude is a next-round reviewer', async t => {
  const fallbackWorkerClasses = ['remediator-claude-corp'];
  const routingOptions = { remediationMode: 'local', env: {} };
  const routing = await resolve({ fallbackWorkerClasses, ...routingOptions });
  assert.deepEqual(routing.skipped, [{ workerClass: 'remediator-claude-corp', reason: 'reviews-next-round:claude' }]);
  const { result, rootDir } = await consumeRecoveredJob(t, {
    rows: [ANTHROPIC_OK], fallbackWorkerClasses, routingOptions,
  });
  assert.equal(result.job.status, 'stopped');
  assert.equal(result.job.remediationPlan.stop.code, OWN_PR);
  assert.equal(result.job.remediationPlan.retryHistory?.length ?? 0, 0);
  assert.equal(claimNextFollowUpJob({ rootDir, claimedAt: '2026-12-05T13:01:00.000Z' }), null);
});

for (const { name, rows, fallbackWorkerClasses, reviewerModels, routingOptions, deadline, resetAt = null } of [
  {
    name: 'mode-blocked fallback with healthy quota',
    rows: [{ ...ANTHROPIC_OK, authPath: 'oauth-corp' }],
    fallbackWorkerClasses: ['remediator-claude-corp'],
    reviewerModels: [],
    routingOptions: { remediationMode: 'local', env: {} },
    deadline: '2026-12-05T13:00:00.000Z',
  },
  {
    name: 'Gemini fallback waiting on alternate reviewer quota',
    rows: [GOOGLE_OK, { ...ANTHROPIC_OK, state: 'exhausted', resetAtUtc: FALLBACK_RESET }],
    fallbackWorkerClasses: ['gemini'],
    reviewerModels: ['gemini'],
    deadline: FALLBACK_RESET,
    resetAt: FALLBACK_RESET,
  },
  {
    name: 'Claude fallback with an earlier corporate reset',
    rows: CLAUDE_ACCOUNTS_CAPPED,
    fallbackWorkerClasses: ['remediator-claude'],
    reviewerModels: [],
    routingOptions: { remediationMode: 'os' },
    deadline: FALLBACK_RESET,
    resetAt: FALLBACK_RESET,
  },
  {
    name: 'Claude fallback whose earlier corporate reset cannot help in local mode',
    rows: CLAUDE_ACCOUNTS_CAPPED,
    fallbackWorkerClasses: ['remediator-claude'],
    reviewerModels: [],
    routingOptions: { remediationMode: 'local', env: {} },
    deadline: CLAUDE_PERSONAL_RESET,
    resetAt: CLAUDE_PERSONAL_RESET,
  },
  {
    name: 'Gemini fallback with a missing provider row',
    rows: [OPENAI_OK],
    fallbackWorkerClasses: ['gemini'],
    deadline: '2026-12-05T13:00:00.000Z',
  },
]) {
  test(`${name} waits for the deadline despite a fresh good quota probe`, async t => {
    const { result, rootDir } = await consumeRecoveredJob(t,
      { rows, fallbackWorkerClasses, reviewerModels, routingOptions });
    const pending = readFollowUpJob(result.jobPath);
    assert.equal(pending.status, 'pending');
    assert.equal(pending.remediationPlan.currentRound, 0);
    assert.equal(pending.remediationPlan.retryAfter, deadline);
    const retry = pending.remediationPlan.retryHistory.at(-1).retryMetadata;
    assert.equal(retry.code, 'remediator-fallback-deferred');
    assert.equal(retry.workerClass, fallbackWorkerClasses[0]);
    assert.equal(retry.resetAt, resetAt);
    assert.equal(retry.providerResetAt, undefined);
    let probes = 0;
    assert.equal(claimNextFollowUpJob({ rootDir, claimedAt: PRIMARY_RESET,
      quotaHoldRevalidator: () => {
        probes++;
        return { available: true, lastGoodAt: PRIMARY_RESET };
      },
    }), null);
    assert.equal(probes, 0);
    const reclaimed = claimNextFollowUpJob({ rootDir, claimedAt: deadline });
    assert.equal(reclaimed.job.status, 'in_progress');
    assert.equal(reclaimed.job.remediationPlan.currentRound, 1);
  });
}

test('a cancellation at the pending rename sees the complete hold and leaves no pending job', t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'fallback-cancel-'));
  const heldAt = new Date(NOW).toISOString();
  createFollowUpJob({ rootDir, repo: 'example/service', prNumber: 12, branch: 'synthetic/fix',
    builderTag: 'codex', reviewerModel: 'claude', reviewBody: '## Verdict\nRequest changes' });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: heldAt });
  const renameSync = fs.renameSync;
  let cancelled;
  const mock = t.mock.method(fs, 'renameSync', (from, to) => {
    renameSync(from, to);
    if (from === claimed.jobPath) {
      cancelled = stopFollowUpJob({ rootDir, jobPath: to, requestedAt: heldAt });
    }
  });
  syncBuiltinESMExports();
  t.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
    rmSync(rootDir, { recursive: true, force: true });
  });

  const result = holdClaimedJobForCappedRemediator({
    rootDir, jobPath: claimed.jobPath, heldAt,
    routing: { workerClass: 'gemini', holdUntil: FALLBACK_RESET, timedRetry: true },
    log: { log() {} },
  });
  assert.equal(cancelled.job.status, 'stopped');
  assert.equal(cancelled.job.remediationPlan.retryHistory.at(-1).retryAfter, FALLBACK_RESET);
  assert.equal(fs.existsSync(result.jobPath), false);
  assert.equal(claimNextFollowUpJob({ rootDir, claimedAt: FALLBACK_RESET }), null);
});

test('a failed Gemini reviewer lookup defers the claim until routing can recover', async t => {
  const readFileSync = fs.readFileSync;
  let available = false;
  const mock = t.mock.method(fs, 'readFileSync', (path, ...args) => {
    if (!available && typeof path === 'string' && path.endsWith('/domains/code-pr.json')) {
      throw Object.assign(new Error('simulated domain read failure'), { code: 'EIO' });
    }
    return readFileSync(path, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
  });

  const options = {
    rows: [GOOGLE_OK, ANTHROPIC_OK], fallbackWorkerClasses: ['gemini'], reviewerModels: ['gemini'],
  };
  const { result, rootDir } = await consumeRecoveredJob(t, options);
  const pending = readFollowUpJob(result.jobPath);
  const deadline = '2026-12-05T13:00:00.000Z';
  assert.equal(result.reason, 'remediator-capped-hold');
  assert.equal(pending.remediationPlan.currentRound, 0);
  assert.equal(pending.remediationPlan.retryAfter, deadline);
  const retry = pending.remediationPlan.retryHistory.at(-1).retryMetadata;
  assert.equal(retry.code, 'remediator-fallback-deferred');
  assert.deepEqual(retry.skipped, [{ workerClass: 'gemini', reason: 'reviews-next-round:gemini;reviewer-route-unavailable' }]);
  assert.equal(claimNextFollowUpJob({ rootDir, claimedAt: FALLBACK_RESET }), null);

  available = true;
  const reclaimed = claimNextFollowUpJob({ rootDir, claimedAt: deadline });
  const routing = await resolve({ ...options, job: reclaimed.job, nowMs: Date.parse(deadline) });
  assert.equal(routing.hold, false);
  assert.equal(routing.workerClass, 'gemini');
  assert.equal(routing.reviewerReassignment.to, 'claude');
});

for (const probeFails of [false, true]) {
  test(`cancellation during a ${probeFails ? 'failed' : 'successful'} quota probe leaves no claimable copy`, async t => {
    const { result, rootDir } = await consumeRecoveredJob(t, {
      rows: [OPENAI_CAPPED, { ...GOOGLE_CAPPED, resetAtUtc: FALLBACK_RESET }],
      fallbackWorkerClasses: ['gemini'],
    });
    let cancelled;
    const claim = claimNextFollowUpJob({ rootDir, claimedAt: PRIMARY_RESET,
      quotaHoldRevalidator: ({ jobPath }) => {
        assert.equal(jobPath, result.jobPath);
        cancelled = stopFollowUpJob({ rootDir, jobPath, requestedAt: PRIMARY_RESET });
        if (probeFails) throw new Error('quota probe failed');
        return { available: true, lastGoodAt: PRIMARY_RESET };
      },
    });
    assert.equal(claim, null);
    assert.equal(readFollowUpJob(cancelled.jobPath).status, 'stopped');
    assert.equal(fs.existsSync(result.jobPath), false);
    assert.equal(claimNextFollowUpJob({ rootDir, claimedAt: FALLBACK_RESET }), null);
  });
}

test('a probe for a replaced quota hold leaves the newer hold alone', async t => {
  const { result, rootDir } = await consumeRecoveredJob(t, {
    rows: [OPENAI_CAPPED, { ...GOOGLE_CAPPED, resetAtUtc: FALLBACK_RESET }],
    fallbackWorkerClasses: ['gemini'],
  });
  const claim = claimNextFollowUpJob({ rootDir, claimedAt: PRIMARY_RESET,
    quotaHoldRevalidator: ({ jobPath }) => {
      const replacement = readFollowUpJob(jobPath);
      replacement.remediationPlan.retryAfter = CLAUDE_PERSONAL_RESET;
      writeFollowUpJob(jobPath, replacement);
      return { available: true, lastGoodAt: PRIMARY_RESET };
    },
  });
  assert.equal(claim, null);
  assert.equal(readFollowUpJob(result.jobPath).remediationPlan.retryAfter, CLAUDE_PERSONAL_RESET);
});

test('a capped advisory job retains its explicit retrigger through a fallback hold', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'fallback-retrigger-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const heldAt = new Date(NOW).toISOString();
  const { job, jobPath } = createFollowUpJob({ rootDir, repo: 'example/service', prNumber: 12,
    branch: 'synthetic/fix', builderTag: 'codex', reviewerModel: 'claude',
    reviewBody: '## Non-blocking issues\n- Advisory finding\n\n## Verdict\nComment only' });
  writeFollowUpJob(jobPath, {
    ...job,
    builderTagRecovery: recoveredCodexJob().builderTagRecovery,
    nonBlockingOnly: true,
    nonBlockingRoundsBefore: 1,
    nonBlockingMaxRounds: 1,
  });
  markFollowUpJobStopped({ rootDir, jobPath, stoppedAt: heldAt, sourceStatus: 'pending',
    stopCode: 'review-settled', stopReason: 'Advisory verdict', commentDeliveryExemption: 'no-remediation-started' });
  const output = { write() {} };
  assert.equal(retriggerRemediation(['--root-dir', rootDir, '--audit-root-dir', rootDir,
    '--repo', 'example/service', '--pr', '12', '--reason', 'address advisory finding'],
  { stdout: output, stderr: output }), 0);
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: heldAt });
  assert.equal(claimed.job.remediationPlan.nextAction.operatorOverride, true);
  const routing = await claimRouting({ job: claimed.job,
    rows: [OPENAI_CAPPED, { ...GOOGLE_CAPPED, resetAtUtc: FALLBACK_RESET }] });
  assert.equal(routing.hold, true);
  assert.equal(routing.workerClass, 'gemini');
  const hold = holdClaimedJobForCappedRemediator({ rootDir, jobPath: claimed.jobPath, heldAt, routing, log: { log() {} } });
  assert.equal(hold.job.remediationPlan.nextAction.operatorOverride, true);
  assert.equal(hold.job.remediationPlan.currentRound, 0);
  const reclaimed = claimNextFollowUpJob({ rootDir, claimedAt: FALLBACK_RESET });
  assert.equal(reclaimed.job.remediationPlan.nextAction.operatorOverride, true);
  assert.equal(reclaimed.job.remediationPlan.currentRound, 1);
  assert.equal(reclaimed.job.preparedFallbackRequeue, undefined);
  const recoveredRouting = await resolve({
    job: reclaimed.job, rows: [OPENAI_CAPPED, GOOGLE_OK], nowMs: Date.parse(FALLBACK_RESET),
  });
  assert.equal(recoveredRouting.hold, false);
  assert.equal(recoveredRouting.workerClass, 'gemini');
});

test('the stale-claim sweep resumes an interrupted fallback hold and continues scanning', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'fallback-recover-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const heldAt = new Date(NOW).toISOString();
  const seed = prNumber => createFollowUpJob({ rootDir, repo: 'example/service', prNumber,
    branch: 'synthetic/fix', builderTag: 'codex', reviewerModel: 'claude', reviewBody: '## Verdict\nRequest changes' });
  const pending = seed(12);
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: heldAt });
  seed(13);
  const following = claimNextFollowUpJob({ rootDir, claimedAt: heldAt });
  writeFollowUpJob(following.jobPath, { ...following.job, lastHeartbeatAt: heldAt });
  const renameSync = fs.renameSync;
  const interruption = Object.assign(new Error('interrupted before pending rename'), { code: 'EIO' });
  const mock = t.mock.method(fs, 'renameSync', (from, to) => {
    if (from === claimed.jobPath && to === pending.jobPath) throw interruption;
    return renameSync(from, to);
  });
  syncBuiltinESMExports();
  try {
    const held = holdClaimedJobForCappedRemediator({ rootDir, jobPath: claimed.jobPath, heldAt,
      routing: { workerClass: 'gemini', holdUntil: FALLBACK_RESET, timedRetry: true }, log: { log() {}, warn() {} },
    });
    assert.equal(held.reason, 'remediator-capped-hold');
    assert.equal(held.jobPath, claimed.jobPath);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  const prepared = readFollowUpJob(claimed.jobPath);
  assert.equal(prepared.status, 'pending');
  assert.equal(fs.existsSync(pending.jobPath), false);

  const swept = await sweepStuckInProgressClaims({ rootDir, nowMs: Date.parse(PRIMARY_RESET), thresholdMs: 60_000,
    maxTransientRetries: 2, sendWorkerSignalImpl: async () => ({ signalled: true }), log: { log() {} } });
  assert.equal(swept.scanned, 2);
  assert.equal(swept.requeued, 2);
  assert.equal(fs.existsSync(claimed.jobPath), false);
  assert.equal(fs.existsSync(following.jobPath), false);
  const recovered = readFollowUpJob(pending.jobPath);
  assert.deepEqual(recovered, prepared);
  assert.equal(recovered.remediationPlan.currentRound, 0);
  assert.equal(recovered.remediationPlan.transientRetries, 0);
  assert.equal(recovered.remediationPlan.retryAfter, FALLBACK_RESET);
});


test('the stale-claim sweep restores an ordinary unfinished claim without changing its record', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'ordinary-claim-recover-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const pending = createFollowUpJob({ rootDir, repo: 'example/service', prNumber: 14,
    branch: 'synthetic/fix', builderTag: 'codex', reviewerModel: 'claude', reviewBody: '## Verdict\nRequest changes' });
  const oldClaim = claimNextFollowUpJob({ rootDir, claimedAt: new Date(NOW).toISOString() });
  writeFollowUpJob(oldClaim.jobPath, pending.job);
  const originalRecord = fs.readFileSync(oldClaim.jobPath, 'utf8');
  fs.utimesSync(oldClaim.jobPath, NOW / 1000, NOW / 1000);
  const sweep = nowMs => sweepStuckInProgressClaims({ rootDir, nowMs, thresholdMs: 60_000, log: { log() {} } });

  assert.equal((await sweep(NOW + 30_000)).requeued, 0);
  assert.equal((await sweep(NOW + 61_000)).requeued, 1);
  assert.equal(fs.existsSync(oldClaim.jobPath), false);
  assert.equal(fs.readFileSync(pending.jobPath, 'utf8'), originalRecord);
  const reclaimed = claimNextFollowUpJob({ rootDir, claimedAt: new Date(NOW + 62_000).toISOString() });
  assert.equal(reclaimed.job.remediationPlan.currentRound, 1);
});

test('the consumer leaves a prepared hold recoverable after bounded rename retries', async t => {
  let attempts = 0;
  const renameSync = fs.renameSync;
  const mock = t.mock.method(fs, 'renameSync', (from, to) => {
    if (from.includes('/in-progress/') && to.includes('/pending/') && from.endsWith('.json')) {
      attempts += 1;
      throw Object.assign(new Error('hold rename failed'), { code: 'EIO' });
    }
    return renameSync(from, to);
  });
  syncBuiltinESMExports();
  let consumed;
  try {
    consumed = await consumeRecoveredJob(t, {
      rows: [OPENAI_CAPPED, { ...GOOGLE_CAPPED, resetAtUtc: FALLBACK_RESET }],
      fallbackWorkerClasses: ['remediator-codex-corp', 'gemini'],
    });
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  const { result, rootDir } = consumed;
  assert.equal(attempts, 3);
  assert.equal(result.reason, 'remediator-capped-hold');
  assert.equal(result.consumed, false);
  const preparedRecord = fs.readFileSync(result.jobPath, 'utf8');
  assert.equal(JSON.parse(preparedRecord).preparedFallbackRequeue, true);
  const swept = await sweepStuckInProgressClaims({ rootDir, nowMs: NOW, thresholdMs: 60_000, log: { log() {} } });
  assert.equal(swept.requeued, 1);
  assert.deepEqual(listInProgressFollowUpJobs(rootDir), []);
  const recoveredRecord = fs.readFileSync(join(getFollowUpJobDir(rootDir, 'pending'), basename(result.jobPath)), 'utf8');
  assert.equal(recoveredRecord, preparedRecord);
  const recovered = JSON.parse(recoveredRecord);
  assert.equal(recovered.remediationPlan.retryAfter, FALLBACK_RESET);
  assert.equal(recovered.remediationPlan.currentRound, 0);
});


for (const archived of [false, true]) {
  test(`the sweep honors a ${archived ? 'previously archived' : 'live'} stop beside an interrupted hold`, async t => {
    const rootDir = mkdtempSync(join(tmpdir(), 'fallback-stopped-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const heldAt = new Date(NOW).toISOString();
    const pending = createFollowUpJob({ rootDir, repo: 'example/service', prNumber: 12,
      branch: 'synthetic/fix', builderTag: 'codex', reviewerModel: 'claude', reviewBody: '## Verdict\nRequest changes' });
    const claimed = claimNextFollowUpJob({ rootDir, claimedAt: heldAt });
    holdClaimedJobForCappedRemediator({ rootDir, jobPath: claimed.jobPath, heldAt,
      routing: { workerClass: 'gemini', holdUntil: FALLBACK_RESET, timedRetry: true }, log: { log() {} } });
    fs.renameSync(pending.jobPath, claimed.jobPath);
    const active = fs.readFileSync(claimed.jobPath);
    const stopped = stopFollowUpJob({ rootDir, jobPath: claimed.jobPath, requestedAt: heldAt });
    const receipt = fs.readFileSync(stopped.jobPath);
    // Recreate the filesystem state after the stop receipt committed but before
    // cancellation removed the prepared source.
    fs.writeFileSync(claimed.jobPath, active);
    assert.equal(archiveStoppedFollowUpJobs({ rootDir, nowMs: NOW + 48 * 60 * 60 * 1000 }).archived, 0);

    let receiptPath = stopped.jobPath;
    if (archived) {
      // Reproduce a previous version archiving the receipt before claim recovery.
      const archiveDir = join(getFollowUpJobDir(rootDir, 'stoppedArchived'), heldAt.slice(0, 7));
      fs.mkdirSync(archiveDir, { recursive: true });
      receiptPath = join(archiveDir, basename(stopped.jobPath));
      fs.renameSync(stopped.jobPath, receiptPath);
    }

    const swept = await sweepStuckInProgressClaims({ rootDir, nowMs: NOW, thresholdMs: 60_000, log: { log() {} } });
    assert.equal(swept.requeued, 0);
    assert.equal(fs.existsSync(claimed.jobPath), false);
    assert.deepEqual(fs.readFileSync(receiptPath), receipt);
    assert.equal(claimNextFollowUpJob({ rootDir, claimedAt: FALLBACK_RESET }), null);
  });
}

test('an interrupted write of the prepared fallback hold is retried', t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'fallback-prepare-retry-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const heldAt = new Date(NOW).toISOString();
  const pending = createFollowUpJob({ rootDir, repo: 'example/service', prNumber: 12,
    branch: 'synthetic/fix', builderTag: 'codex', reviewerModel: 'claude', reviewBody: '## Verdict\nRequest changes' });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: heldAt });
  const rename = fs.renameSync;
  let writes = 0;
  const mock = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === claimed.jobPath && ++writes === 1) {
      throw Object.assign(new Error('interrupted prepared record write'), { code: 'EIO' });
    }
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    const held = holdClaimedJobForCappedRemediator({ rootDir, jobPath: claimed.jobPath, heldAt,
      routing: { workerClass: 'gemini', holdUntil: FALLBACK_RESET, timedRetry: true }, log: { log() {} } });
    assert.equal(writes, 2);
    assert.equal(held.jobPath, pending.jobPath);
    assert.equal(held.job.remediationPlan.retryAfter, FALLBACK_RESET);
    assert.equal(held.job.remediationPlan.currentRound, 0);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});

test('the consumer defers a busy fallback hold and the sweep restores it without charging a retry', async t => {
  let lockFd;
  try {
    const { result, rootDir } = await consumeRecoveredJob(t, {
      rows: [OPENAI_CAPPED, { ...GOOGLE_CAPPED, resetAtUtc: FALLBACK_RESET }],
      fallbackWorkerClasses: ['remediator-codex-corp', 'gemini'],
      onResolvedRouting: root => {
        lockFd = fs.openSync(join(root, 'data', 'follow-up-jobs', '.write.lock'), 'a');
        fsExt.flockSync(lockFd, 'exnb');
      },
    });
    assert.equal(result.reason, 'fallback-hold-queue-busy');
    assert.equal(result.consumed, false);
    assert.equal(readFollowUpJob(result.jobPath).status, 'in_progress');
    assert.deepEqual(fs.readdirSync(getFollowUpJobDir(rootDir, 'failed')), []);
    const sweep = nowMs => sweepStuckInProgressClaims({ rootDir, nowMs, thresholdMs: 1, log: { log() {} } });
    assert.equal((await sweep(NOW + 60_000)).skipped, 1);
    fs.closeSync(lockFd);
    lockFd = undefined;

    await sweep(NOW + 60_000);
    assert.equal(fs.existsSync(result.jobPath), false);
    const pending = readFollowUpJob(join(getFollowUpJobDir(rootDir, 'pending'), basename(result.jobPath)));
    assert.equal(pending.remediationPlan.retryAfter, FALLBACK_RESET);
    assert.equal(pending.remediationPlan.currentRound, 0);
    assert.equal(pending.remediationPlan.transientRetries, 0);
  } finally {
    if (lockFd !== undefined) fs.closeSync(lockFd);
  }
});
