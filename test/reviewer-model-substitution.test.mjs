// GEMNEONGONE-01: synthetic names only; no live model or registry is consulted.
import './helpers/dispatch-files-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

import { seedWorkerRegistry } from './helpers/dispatch-files-fixture.mjs';
import { resolveReviewerExecution } from '../src/reviewer-harness.mjs';
import { spawnReviewer } from '../src/reviewer-spawn-settle.mjs';
import { chooseLiveCatalogModel } from '../src/reviewer-model-substitution.mjs';
import { createCliDirectReviewerRuntimeAdapter } from '../src/adapters/reviewer-runtime/cli-direct/index.mjs';
import { beginReviewerPass, completeReviewerPass } from '../src/reviewer-pass-tokens.mjs';
import { ensureReviewStateSchema, openReviewStateDb } from '../src/review-state.mjs';

const REFUSED = 'Model A (High)';
const ALLOWED = ['Model A (High)', 'Model B (High)', 'Model C (High)'];

test('the Gemini child checks the registry pin before using an Antigravity alias', async t => {
  const root = await mkdtemp(join(tmpdir(), 'reviewer-alias-registry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  seedWorkerRegistry(root, {
    'gemini-reviewer': { defaultModel: 'Gemini 4 Neon (High)', allowedModels: ['Gemini 4 Neon (High)'] },
  });
  const env = { HQ_ROOT: root, HAM_HQ_ROOT: root,
    GEMINI_REVIEWER_MODEL: 'Gemini 4 Neon (High)', GEMINI_REVIEWER_RUNTIME_ALIAS: 'Gemini Neon (High)' };
  const run = (override = {}, geminiRuntime = 'antigravity') =>
    resolveReviewerExecution('gemini', { env: { ...env, ...override }, geminiRuntime, log: { info() {} } });
  assert.equal(run().model, 'Gemini Neon (High)');
  assert.equal(run().modelSource, 'runtime-display-token');
  assert.throws(() => run({ GEMINI_REVIEWER_MODEL: 'Gemini 5 Neon (High)' }), /invalid model pin/);
  assert.throws(() => run({ GEMINI_REVIEWER_RUNTIME_ALIAS: 'Gemini Carbon (High)' }), /invalid model pin/);
  assert.throws(() => run({}, 'cli'), /invalid model pin/);
});

test('chooseLiveCatalogModel follows allowedModels order, not vendor order', () => {
  assert.deepEqual(chooseLiveCatalogModel({
    allowedModels: ALLOWED, refusedModel: REFUSED,
    availableModels: ['Model C (High)', ' Model B (High) ', 'Other (High)'],
  }), { model: 'Model B (High)', matchRule: 'exact' });
});

test('chooseLiveCatalogModel never picks the refused model or an unlisted one', () => {
  assert.equal(chooseLiveCatalogModel({
    allowedModels: ALLOWED, refusedModel: REFUSED, availableModels: ['Model A (High)', 'Other (High)'],
  }), null);
  assert.equal(chooseLiveCatalogModel({ allowedModels: ALLOWED, refusedModel: REFUSED, availableModels: [] }), null);
});

test('chooseLiveCatalogModel matches an unversioned alias of the allowlisted name only', () => {
  const allowedModels = ['Model 4 Neon (High)', 'Model 4 Carbon (High)'];
  assert.deepEqual(chooseLiveCatalogModel({
    allowedModels, refusedModel: 'Model 4 Neon (High)', availableModels: ['Model Carbon (High)', 'Model Neon (High)'],
  }), { model: 'Model Neon (High)', registryModel: 'Model 4 Neon (High)', matchRule: 'unversioned-alias' });
  // Reverse: the allowlisted name has no number to drop.
  assert.equal(chooseLiveCatalogModel({
    allowedModels: ['Model Neon (High)'], refusedModel: 'gone', availableModels: ['Model 4 Neon (High)'],
  }), null);
  // Different generation number.
  assert.equal(chooseLiveCatalogModel({
    allowedModels, refusedModel: 'gone', availableModels: ['Model 5 Neon (High)', 'Model 5 Carbon (High)'],
  }), null);
});

async function run({ results, runtime = 'antigravity', allowed = ALLOWED, canFallback = false }) {
  const rootDir = await mkdtemp(join(tmpdir(), 'model-substitution-'));
  const calls = [];
  const alerts = [];
  const transfers = [];
  const settled = [];
  const begun = [];
  try {
    const db = openReviewStateDb(rootDir);
    try { ensureReviewStateSchema(db); } finally { db.close(); }
    const env = { AGENT_OS_REVIEWER_QUOTA_CHECK_ENABLED: 'false' };
    const result = await spawnReviewer({
      repo: 'example/synthetic', prNumber: 99, rootDir, reviewerModel: 'gemini', builderTag: 'codex',
      botTokenEnv: 'SYNTHETIC_TOKEN', reviewerHeadSha: 'deadbeef', reviewerSessionUuid: randomUUID(),
      reviewAttemptNumber: 1, reviewDbAttemptNumber: 1, maxRemediationRounds: 2, quotaCheckEnv: env, env,
      readReviewerQuotaDecisionImpl: async () => ({ available: true }),
      resolveGeminiRuntimeImpl: () => runtime,
      readReviewerClassAllowedModelsImpl: async () => allowed,
      geminiQuotaFallbackRoute: canFallback ? { reviewerModel: 'claude-code' } : undefined,
      deliverAlertImpl: async (message, options) => alerts.push({ message, options }),
      onGeminiQuotaFallback: route => transfers.push(route),
      onPostOperationSettled: value => settled.push(value),
      beginReviewerPassImpl: (root, pass) => { begun.push(pass); return beginReviewerPass(root, pass); },
      completeReviewerPassImpl: completeReviewerPass,
      postGitHubReviewWithCaptureImpl: async () => {},
      readBestReviewerEvidenceTokenUsageImpl: async () => null,
      ledgerLookupSleepImpl: async () => {},
      reviewerRuntimeAdapterOverride: {
        async spawnReviewer(request) {
          calls.push(request);
          return results[Math.min(calls.length, results.length) - 1];
        },
      },
    });
    return { result, calls, alerts, transfers, settled, begun };
  } finally { await rm(rootDir, { recursive: true, force: true }); }
}

const refusal = (offered, refused = REFUSED) => ({
  ok: false, failureClass: 'reviewer-model-unavailable', error: 'invalid model selection',
  failureDetail: { refusedModel: refused, availableModels: offered },
});
const success = { ok: true, reviewBody: 'synthetic review', reviewBodyDelivery: 'adapter' };

test('a refusal offering an allowlisted model retries once on it and completes', async () => {
  const { result, calls, alerts, transfers, settled, begun } = await run({
    results: [refusal(['Model C (High)', 'Model B (High)']), success],
  });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].subjectContext.reviewerModelOverride, undefined);
  assert.equal(calls[1].subjectContext.reviewerModelOverride, 'Model B (High)');
  assert.notEqual(calls[1].sessionUuid, calls[0].sessionUuid);
  assert.equal(transfers.length, 1);
  assert.equal(transfers[0].reviewerSessionUuid, calls[1].sessionUuid);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].message, /Retrying once on allowlisted Model B \(High\) \(exact\)/);
  assert.equal(settled.length, 1);
  assert.equal(settled[0].ok, true);
  assert.equal(begun.length, 2);
  assert.deepEqual(begun.map(pass => pass.attemptNumber), [1, 2]);
  assert.deepEqual(calls.map(call => call.subjectContext.reviewAttemptNumber), [1, 1]);
  assert.equal(begun[0].metadata.reviewerModelSubstitution, undefined);
  assert.deepEqual(begun[1].metadata.reviewerModelSubstitution, {
    refusedModel: REFUSED, chosenModel: 'Model B (High)', source: 'live-catalog', matchRule: 'exact',
  });
});

test('an unversioned vendor rename is recovered through the alias rule', async () => {
  const { result, calls, alerts, begun } = await run({
    allowed: ['Model 4 Neon (High)', 'Model 4 Carbon (High)'],
    results: [refusal(['Model Carbon (High)', 'Model Neon (High)'], 'Model 4 Neon (High)'), success],
  });
  assert.equal(result.ok, true);
  assert.equal(calls[1].subjectContext.reviewerModelOverride, 'Model 4 Neon (High)');
  assert.equal(calls[1].subjectContext.reviewerRuntimeModelAlias, 'Model Neon (High)');
  assert.match(alerts[0].message, /\(unversioned-alias\)/);
  assert.equal(begun[1].metadata.reviewerModelSubstitution.matchRule, 'unversioned-alias');
});

test('a refusal with no allowlisted model keeps fallback or terminal behavior', async () => {
  const terminal = await run({ results: [refusal(['Other (High)'])] });
  assert.equal(terminal.calls.length, 1);
  assert.equal(terminal.result.failureClass, 'reviewer-model-unavailable');
  assert.equal(terminal.transfers.length, 0);
  assert.equal(terminal.settled.length, 1);
  assert.doesNotMatch(terminal.alerts[0].message, /Retrying once/);

  const fallback = await run({ canFallback: true, results: [refusal(['Other (High)']), success] });
  assert.equal(fallback.result.ok, true);
  assert.deepEqual(fallback.calls.map(call => call.model), ['gemini', 'claude-code']);
  assert.equal(fallback.calls[1].subjectContext.reviewerModelOverride, undefined);
});

test('a refused substitute is not substituted again', async () => {
  const terminal = await run({ results: [refusal(['Model B (High)', 'Model C (High)']), refusal(['Model C (High)'], 'Model B (High)')] });
  assert.equal(terminal.calls.length, 2);
  assert.equal(terminal.result.failureClass, 'reviewer-model-unavailable');
  assert.equal(terminal.alerts.length, 1);
  assert.equal(terminal.settled.length, 1);

  const fallback = await run({ canFallback: true,
    results: [refusal(['Model B (High)', 'Model C (High)']), refusal(['Model C (High)'], 'Model B (High)'), success] });
  assert.equal(fallback.result.ok, true);
  assert.deepEqual(fallback.calls.map(call => call.model), ['gemini', 'gemini', 'claude-code']);
  assert.equal(fallback.calls[2].subjectContext.reviewerModelOverride, undefined);
});

test('non-Antigravity runtimes are unchanged', async () => {
  const { result, calls, transfers } = await run({ runtime: 'cli', results: [refusal(['Model B (High)'])] });
  assert.equal(calls.length, 1);
  assert.equal(transfers.length, 0);
  assert.equal(result.failureClass, 'reviewer-model-unavailable');
});

test('the cli-direct adapter hands the substitute to the reviewer child as its model pin', async () => {
  const rootDir = await mkdtemp(join(tmpdir(), 'model-substitution-adapter-'));
  try {
    let childEnv = null;
    const adapter = createCliDirectReviewerRuntimeAdapter({
      rootDir, preflightImpl: null, resolveNodeBinImpl: () => 'node',
      spawnCapturedImpl: async (_bin, _argv, options) => { childEnv = options.env; return { stdout: '', stderr: '' }; },
    });
    await adapter.spawnReviewer({ model: 'gemini', sessionUuid: randomUUID(), forbiddenFallbacks: [],
      subjectContext: { reviewerModel: 'gemini', reviewerModelOverride: 'Model 4 Neon (High)',
        reviewerRuntimeModelAlias: 'Model Neon (High)', reviewerAttribution: undefined, repo: 'example/synthetic', prNumber: 99 } }).catch(() => {});
    assert.equal(childEnv?.GEMINI_REVIEWER_MODEL, 'Model 4 Neon (High)');
    assert.equal(childEnv?.GEMINI_REVIEWER_RUNTIME_ALIAS, 'Model Neon (High)');
  } finally { await rm(rootDir, { recursive: true, force: true }); }
});

test('substitute model validation failure can use the cross-model fallback', async () => {
  const { result, calls, settled } = await run({ canFallback: true,
    results: [refusal(['Model B (High)']), { ok: false, failureClass: 'reviewer-configuration-error',
      error: '[reviewer-configuration-error] invalid model pin for gemini-reviewer: withdrawn' }, success] });
  assert.equal(result.ok, true);
  assert.deepEqual(calls.map(call => call.model), ['gemini', 'gemini', 'claude-code']);
  assert.deepEqual(settled.map(value => value.ok), [true]);
});
