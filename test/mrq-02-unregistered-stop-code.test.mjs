// MRQ-02: an unregistered closer stop code is an infrastructure stop. It is
// retried through the existing owned retry (no extra credit), alerted once per
// code per day, and never recorded as stop-reason-unregistered. Retryable
// hammer deferrals name their continuation: a re-drive on the same head.
// Synthetic fixtures only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { HAMMER_STOP_ORIGINS, STOP_CODE_UNREGISTERED_EVENT, UNREGISTERED_STOP_CODE, hammerStopOrigin,
  registeredHammerStopOrigin, setUnregisteredStopCodeSink } from '../src/ama/hammer-stop-origin.mjs';
import { HAMMER_RETRYABLE_READ_OUTCOMES, hammerPhaseAttempt, hammerRedriveContinuation,
} from '../src/ama/hammer-phase-outcome.mjs';
import { CloserCorrectionRequired, recordHammerEarlyFailure } from '../src/ama/hammer-terminal-audit.mjs';
import { readAmaAuditEntry } from '../src/ama/audit.mjs';
import { retryableAmaCloserDeferralOutcome } from '../src/ama/closer-lease.mjs';
import { classifyCloserOutcome } from '../src/ama/closer-inconclusive-retry.mjs';

const REPO = 'synthetic/repo';
const PR = 7;
const HEAD = 'd'.repeat(40);
const LRQ = 'lrq_synthetic-mrq-02';

test('documentation and policy stops preserve the emitted reason without an infrastructure re-drive', () => {
  for (const reason of ['doc-currency-required', 'doc-currency-failed', 'doc-currency-blocking-contract-drift',
    'base-policy-failed', 'branch-protection-failed']) {
    assert.equal(registeredHammerStopOrigin(reason), 'world', reason);
    const attempt = { outcome: 'failed-without-merge', reason };
    assert.deepEqual(hammerPhaseAttempt(attempt, { headSha: HEAD }), attempt);
  }
});

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'mrq-02-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
function captureAlerts(t) {
  const alerts = [];
  t.after(setUnregisteredStopCodeSink(alert => alerts.push(alert)));
  return alerts;
}
const auditEnv = (root, extra = {}) => ({ HAM_HQ_ROOT: root, HAM_REPO: REPO, HAM_PR_NUMBER: String(PR),
  HAM_TARGET_REMEDIATION_SHA: HEAD, HQ_LAUNCH_REQUEST_ID: LRQ, ...extra });

test('an unregistered code classifies as infrastructure instead of throwing', t => {
  captureAlerts(t);
  assert.equal(registeredHammerStopOrigin('synthetic-new-stop'), null);
  assert.equal(hammerStopOrigin('synthetic-new-stop'), 'infrastructure');
  assert.equal(hammerStopOrigin('synthetic-new-stop:detail'), 'infrastructure');
  assert.throws(() => hammerStopOrigin('Not A Code'), /Malformed/);
});

test('an unregistered code alerts once per code per UTC day', t => {
  const alerts = captureAlerts(t);
  const day1 = new Date('2026-10-12T01:00:00Z');
  hammerStopOrigin('synthetic-alpha', { now: day1 });
  hammerStopOrigin('synthetic-alpha:other-detail', { now: new Date('2026-10-12T23:00:00Z') });
  hammerStopOrigin('synthetic-beta', { now: day1 });
  hammerStopOrigin('synthetic-alpha', { now: new Date('2026-10-13T00:01:00Z') });
  assert.deepEqual(alerts, [
    { event: STOP_CODE_UNREGISTERED_EVENT, code: 'synthetic-alpha', day: '2026-10-12' },
    { event: STOP_CODE_UNREGISTERED_EVENT, code: 'synthetic-beta', day: '2026-10-12' },
    { event: STOP_CODE_UNREGISTERED_EVENT, code: 'synthetic-alpha', day: '2026-10-13' },
  ]);
  // Registered codes and side-effect-free reads never alert.
  hammerStopOrigin('legacy-writer-timeout');
  registeredHammerStopOrigin('synthetic-gamma');
  assert.equal(alerts.length, 3);
});

test('a failing alert sink never breaks classification', t => {
  t.after(setUnregisteredStopCodeSink(() => { throw new Error('synthetic sink failure'); }));
  assert.equal(hammerStopOrigin('synthetic-sink-failure'), 'infrastructure');
});

test('the daily alert cache retains only the active UTC day across rollovers', t => {
  const alerts = captureAlerts(t);
  // Observe the private cache without adding a production inspection API.
  let cache;
  const add = Set.prototype.add;
  const spy = t.mock.method(Set.prototype, 'add', function (key) {
    if (key === '2026-10-12|synthetic-retention-alpha') cache = this;
    return add.call(this, key);
  });
  hammerStopOrigin('synthetic-retention-alpha', { now: '2026-10-12T23:59:59Z' });
  spy.mock.restore();
  assert.ok(cache instanceof Set);
  hammerStopOrigin('synthetic-retention-beta', { now: '2026-10-12T23:59:59Z' });
  assert.equal(cache.size, 2);

  hammerStopOrigin('synthetic-retention-alpha', { now: '2026-10-13T00:00:00Z' });
  assert.deepEqual([...cache], ['2026-10-13|synthetic-retention-alpha']);
  hammerStopOrigin('synthetic-retention-alpha:detail', { now: '2026-10-13T23:59:59Z' });
  assert.equal(alerts.length, 3, 'same-day repeats stay suppressed after rollover');
  hammerStopOrigin('synthetic-retention-beta', { now: '2026-11-01T00:00:00Z' });
  assert.deepEqual([...cache], ['2026-11-01|synthetic-retention-beta']);
  assert.equal(alerts.length, 4);
});

test('the terminal audit records an unknown code as a retried infrastructure deferral, never stop-reason-unregistered', t => {
  const root = scratch(t);
  const alerts = captureAlerts(t);
  // A run directory makes closer faults demand an in-run correction; an
  // infrastructure stop must not.
  const env = auditEnv(root, { HAM_RUN_DIR: root });
  recordHammerEarlyFailure('synthetic-unknown-stop', { env, final: true });
  const entry = readAmaAuditEntry(root, REPO, PR, HEAD);
  const attempt = entry.attempts.at(-1);
  assert.equal(attempt.reason, UNREGISTERED_STOP_CODE);
  assert.equal(attempt.originalReason, 'synthetic-unknown-stop');
  assert.equal(attempt.stopOrigin, 'infrastructure');
  assert.equal(attempt.outcome, 'deferred');
  assert.equal(entry.attempts.some(item => item.reason === 'stop-reason-unregistered'), false);
  assert.deepEqual(attempt.continuation && { ...attempt.continuation, notBefore: typeof attempt.continuation.notBefore },
    { kind: 'redrive', owner: 'watcher', headSha: HEAD, notBefore: 'string', lease: 'fresh' });
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].code, 'synthetic-unknown-stop');
  // Retried through the existing owned retry: the same paths as every other
  // registered infrastructure deferral.
  assert.equal(HAMMER_STOP_ORIGINS[UNREGISTERED_STOP_CODE], 'infrastructure');
  assert.equal(HAMMER_RETRYABLE_READ_OUTCOMES.has(UNREGISTERED_STOP_CODE), true);
  assert.equal(retryableAmaCloserDeferralOutcome(attempt), `retryable-${UNREGISTERED_STOP_CODE}`);
  assert.equal(classifyCloserOutcome({ reason: UNREGISTERED_STOP_CODE }).kind, 'inconclusive');
});

test('an unregistered code seen only at launch end keeps the bounded counted path (no extra credit)', t => {
  const alerts = captureAlerts(t);
  assert.deepEqual(classifyCloserOutcome({ reason: 'synthetic-launch-end-code' }),
    { kind: 'real', reason: 'synthetic-launch-end-code', origin: 'unknown' });
  assert.equal(alerts.length, 0);
});

test('world and closer codes keep their origins and terminal audits', t => {
  const root = scratch(t);
  captureAlerts(t);
  assert.equal(hammerStopOrigin('head-changed'), 'world');
  assert.equal(hammerStopOrigin('merge-target-unparseable'), 'closer');
  recordHammerEarlyFailure('head-changed', { env: auditEnv(root), final: true });
  const world = readAmaAuditEntry(root, REPO, PR, HEAD).attempts.at(-1);
  assert.equal(world.outcome, 'failed-without-merge');
  assert.equal(world.stopOrigin, 'world');
  assert.equal(world.continuation, undefined, 'a world refusal names no re-drive');

  const closerRoot = scratch(t);
  const env = auditEnv(closerRoot, { HAM_RUN_DIR: closerRoot });
  assert.throws(() => recordHammerEarlyFailure('merge-target-unparseable', { env, final: true }), CloserCorrectionRequired);
  recordHammerEarlyFailure('merge-target-unparseable', { env, final: true });
  const closer = readAmaAuditEntry(closerRoot, REPO, PR, HEAD).attempts.at(-1);
  assert.equal(closer.reason, 'merge-target-unparseable');
  assert.equal(closer.stopOrigin, 'closer');
  assert.equal(closer.outcome, 'deferred');
  assert.equal(closer.continuation.kind, 'redrive');
});

test('a terminal missing-companion stop records a world dependency and its known identity', t => {
  const root = scratch(t);
  const alerts = captureAlerts(t);
  const reason = 'companion-submodule-pr-missing';
  const companionWait = { repo: 'synthetic/component', branch: 'topic/component', prNumber: 8 };
  recordHammerEarlyFailure(reason, { env: auditEnv(root) });
  recordHammerEarlyFailure(reason, { env: auditEnv(root), final: true, companionWait });
  const attempt = readAmaAuditEntry(root, REPO, PR, HEAD).attempts.at(-1);
  assert.equal(registeredHammerStopOrigin(reason), 'world');
  assert.equal(attempt.stopOrigin, 'world');
  assert.equal(attempt.outcome, 'failed-without-merge');
  assert.deepEqual(attempt.companionWait, companionWait);
  assert.equal(attempt.continuation, undefined);
  assert.equal(alerts.length, 0);
});

test('validation diagnostics only bypass audit deduplication for a validation failure', t => {
  const root = scratch(t);
  const diagnostics = { testNames: ['fixture test'], outputTail: 'fixture failure' };
  const record = (reason, env) => {
    recordHammerEarlyFailure(reason, { env });
    recordHammerEarlyFailure(reason, { env, validationFailure: diagnostics });
    recordHammerEarlyFailure(reason, { env, validationFailure: diagnostics });
    return readAmaAuditEntry(root, REPO, PR, HEAD).attempts.filter(attempt => attempt.reason === reason);
  };
  assert.equal(record('head-changed', auditEnv(root)).length, 1);
  const attempts = record('validation-failed', { ...auditEnv(root), HQ_LAUNCH_REQUEST_ID: 'lrq_other' });
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts.at(-1).validationFailure, diagnostics);
});

test('malformed companion JSON still records the terminal world stop', t => {
  const root = scratch(t);
  const result = spawnSync(process.execPath, ['bin/hammer-terminal-audit.mjs', '--final',
    'companion-submodule-pr-missing', HEAD, '{"repo":'], {
    env: { ...process.env, ...auditEnv(root) }, encoding: 'utf8', timeout: 10_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /invalid companion wait JSON/);
  const attempt = readAmaAuditEntry(root, REPO, PR, HEAD).attempts.at(-1);
  assert.equal(attempt.reason, 'companion-submodule-pr-missing');
  assert.equal(attempt.stopOrigin, 'world');
  assert.equal(attempt.outcome, 'failed-without-merge');
  assert.equal(attempt.companionWait, undefined);
});

test('the re-drive continuation is bound to the head and omitted for in-run retries', () => {
  const now = '2026-10-12T01:00:00.000Z';
  assert.deepEqual(hammerPhaseAttempt({ outcome: 'failed-without-merge', reason: 'legacy-writer-timeout' },
    { headSha: HEAD.toUpperCase(), now }).continuation,
  { kind: 'redrive', owner: 'watcher', headSha: HEAD, notBefore: now, lease: 'fresh' });
  assert.equal(hammerPhaseAttempt({ outcome: 'deferred', reason: 'legacy-writer-timeout', inRunRetry: true },
    { headSha: HEAD, now }).continuation, undefined);
  assert.equal(hammerPhaseAttempt({ outcome: 'deferred', reason: 'legacy-writer-timeout' }).continuation, undefined,
    'no head, no continuation');
  const kept = { kind: 'park', owner: 'operator', operatorAction: 'synthetic action' };
  assert.equal(hammerPhaseAttempt({ outcome: 'deferred', reason: 'legacy-writer-timeout', continuation: kept },
    { headSha: HEAD, now }).continuation, kept);
  assert.equal(hammerPhaseAttempt({ outcome: 'failed-without-merge', reason: 'head-changed' },
    { headSha: HEAD, now }).continuation, undefined);
  assert.equal(hammerRedriveContinuation({ headSha: 'not-a-sha' }), null);
});
