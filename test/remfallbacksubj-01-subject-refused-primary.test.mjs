import './helpers/registry-session-fixture.mjs';
import './helpers/load-aware-timeout-fixture.mjs';
// REMFALLBACKSUBJ-01: a primary remediator refused for the subject (for
// example `builder-cannot-remediate-own-pr` on a recovered [codex] build) used
// to hold before a single fallback was evaluated. The refused primary is now
// treated as capped: its unrefused fallbacks are walked under the existing
// quota, mode and next-round reviewer rules. Synthetic and offline.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  resolveClaimedRemediatorRouting,
  resolveRemediationWorkerClassWithFallback,
} from '../src/remediation-worker-class-fallback.mjs';

const NOW = Date.parse('2026-12-05T12:00:00.000Z');
const HERMETIC = { topPath: '/dev/null' };
const OPENAI_OK = { provider: 'openai', authPath: 'oauth', state: 'ok' };
const ANTHROPIC_OK = { provider: 'anthropic', authPath: 'oauth', state: 'ok' };
const GOOGLE_OK = { provider: 'google', authPath: 'agy', state: 'ok' };
const GOOGLE_CAPPED = { provider: 'google', authPath: 'agy', state: 'exhausted' };
const OWN_PR = 'builder-cannot-remediate-own-pr';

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
  assert.equal(result.reason, 'no-available-fallback');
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

test('the claim-time path keeps the routed fallback; its subject guard does not re-hold it', async () => {
  const warnings = [];
  const routing = await resolveClaimedRemediatorRouting({
    job: recoveredCodexJob(), primary: 'codex', nowMs: NOW, ...HERMETIC,
    env: { AGENT_OS_CONFIG_PATH: '/dev/null', AGENT_OS_ROLES_REMEDIATOR_FALLBACK: 'remediator-codex-corp,gemini' },
    ensureWorkerRegistryReadyImpl: async () => true, log: { warn: (line) => warnings.push(line) },
    resolveImpl: (args) => resolveRemediationWorkerClassWithFallback({ ...args, reviewerModels: ['claude'],
      selectAccountImpl: async () => null, modelForClass: () => 'synthetic-model',
      execFileImpl: fleet([OPENAI_OK, ANTHROPIC_OK, GOOGLE_OK]) }),
  });
  assert.equal(routing.workerClass, 'gemini');
  assert.equal(routing.hold, false);
  assert.ok(warnings.some((line) => /cap-fallback: routed=codex -> gemini \(routed remediator capped: builder-cannot-remediate-own-pr/.test(line)));
});
