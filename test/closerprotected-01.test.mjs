// CLOSERPROTECTED-01: a closer that cannot repair red required checks because
// the fix lies in a protected path outside the PR's diff must end on a
// registered, non-infrastructure stop. That stop is not re-driven on the same
// head; it reaches the PR's builder through the existing scoped PR-update
// route. Synthetic fixtures only.
import './helpers/rate-limit-state-isolation.mjs';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { HAMMER_STOP_ORIGINS, UNREGISTERED_STOP_CODE, hammerStopOrigin, registeredHammerStopOrigin,
  setUnregisteredStopCodeSink } from '../src/ama/hammer-stop-origin.mjs';
import { HAMMER_RETRYABLE_READ_OUTCOMES } from '../src/ama/hammer-phase-outcome.mjs';
import { recordHammerEarlyFailure } from '../src/ama/hammer-terminal-audit.mjs';
import { readAmaAuditEntry } from '../src/ama/audit.mjs';
import { retryableAmaCloserDeferralOutcome } from '../src/ama/closer-lease.mjs';
import { classifyCloserOutcome } from '../src/ama/closer-inconclusive-retry.mjs';
import { readHammerStopForHead } from '../src/ama/hammer-stop-hold.mjs';
import { recoverAmaAutomation } from '../src/ama/automated-recovery.mjs';
import { maybeDispatchAmaClosureFor } from '../src/ama-closure-orchestration.mjs';
import { hasHammerDispatchIntent } from '../src/ama/closure-next-action.mjs';
import { builderOwnedStopRecord } from '../src/ama/builder-owned-stop.mjs';
import { REMEDIATION_PROTECTED_PATHS } from '../src/remediation-scope.mjs';

const REPO = 'synthetic/subject';
const PR = 5;
const HEAD = 'a'.repeat(40);
const LRQ = 'lrq_synthetic-closerprotected-01';
const AT = '2026-01-01T00:00:00.000Z';
const quiet = { log() {}, warn() {}, error() {} };
const CHECK = 'ci/check-state-machine-projections';
const PATHS = ['scripts/check-state-machine-projections.test.mjs'];
const SUMMARY = 'Check fails in src/ama/closer-inconclusive-retry.mjs after the manifest rename.';
const HANDOFF = { failedChecks: [CHECK], protectedPaths: PATHS, summary: SUMMARY };

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'closerprotected-01-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
const auditEnv = root => ({ HAM_HQ_ROOT: root, HQ_ROOT: root, HAM_REPO: REPO, HAM_PR_NUMBER: String(PR),
  HAM_TARGET_REMEDIATION_SHA: HEAD, HQ_LAUNCH_REQUEST_ID: LRQ });
function lastAttempt(root) {
  return readAmaAuditEntry(root, REPO, PR, HEAD).attempts.at(-1);
}

// The closer ends its run on `reason`. The first call is the phase record; the
// controller then declares the final exit with the closer's stop details.
function closerEnds(root, reason, builderHandoff = HANDOFF) {
  const env = auditEnv(root);
  recordHammerEarlyFailure(reason, { env, headSha: HEAD });
  recordHammerEarlyFailure(reason, { env, headSha: HEAD, final: true, builderHandoff });
}

// The watcher's real closure pass over the recorded audit. Any closer launch
// it selects is observed, never executed.
function closureFixture(root, launches) {
  const body = '## Blocking issues\n- None.\n\n## Non-blocking issues\n- Synthetic finding\n\n## Verdict\nComment only';
  const unit = { __typename: 'CheckRun', name: CHECK, status: 'COMPLETED', conclusion: 'FAILURE' };
  const args = { rootDir: root, repoPath: REPO, prNumber: PR, currentRevisionRef: HEAD,
    reviewStateRow: { repo: REPO, pr_number: PR, pr_state: 'open', review_status: 'posted',
      reviewer: 'codex', reviewer_head_sha: HEAD, review_body: body, posted_at: AT },
    dispatchJob: { remediationStopCode: 'max-rounds-reached' }, labelNames: [],
    candidate: { headSha: HEAD, prState: 'OPEN', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
      statusCheckRollup: [unit] },
    env: { HQ_ROOT: root },
    now: () => Date.parse('2026-01-01T02:00:00.000Z'), logger: quiet,
    deliverAlertImpl: async () => {},
    loadConfigImpl: () => ({ getMergeAuthorityConfig: () => ({ enabled: true, strictNonBlockingRemediation: true,
      requiredCheckContexts: [CHECK] }) }),
    fetchLatestHeadReviewBodiesImpl: async () => [body],
    fetchMergedProtectiveDependentsImpl: async () => [],
    requestEligibleHammerWakeImpl: () => ({ requested: false }),
    observeClosureWaitImpl: async () => ({ exhausted: true, retryAfterMs: 30_000 }),
    runDaemonCleanMergeAttemptImpl: async () => ({ disposition: 'not-taken' }),
    // The closer admits a launch only when the shared next action selects a
    // hammer dispatch for this exact head. Launches are observed, never run.
    maybeDispatchAmaCloserImpl: async args => {
      if (!hasHammerDispatchIntent(args.sharedNextAction, { repo: REPO, prNumber: PR, headSha: HEAD })) {
        return { dispatched: false, skipMergeAgent: true, recoveryWait: true,
          reason: 'hammer-stop-awaiting-input-change' };
      }
      launches.push(['hq', 'dispatch', '--pr', String(PR)]);
      return { dispatched: true, reason: 'dispatched', launchRequestId: 'launch-redrive' };
    } };
  return args;
}

// The existing scoped PR-update route: automated recovery dispatches it.
function recovery(root, result, commands) {
  return {
    rootDir: root, repo: REPO, prNumber: PR, headSha: HEAD, result, logger: quiet,
    now: () => Date.parse('2026-01-01T02:00:00.000Z'), pageImpl: async () => {},
    readRepairStatusImpl: async () => ({ ok: true, row: { status: 'running' } }),
    repairOptions: { cfg: { enabled: true, autonomousMergeExecutionEnabled: true, hammerLifetimeDispatchCeiling: 6 },
      env: { HQ_ROOT: root }, fleetStopImpl: () => null, workerClassImpl: () => 'codex',
      probeOwnershipImpl: async () => ({ owned: false, uncertain: false }),
      execFileImpl: async (command, args) => {
        commands.push([command, ...args]);
        if (command === 'gh') return { stdout: JSON.stringify({ state: 'OPEN', headRefOid: HEAD,
          headRefName: 'fixture/builder-branch', isDraft: false, labels: [] }) };
        return { stdout: JSON.stringify({ launchRequestId: 'repair-builder-01', status: 'queued' }) };
      } },
  };
}

test('protected-path review remediation does not claim failed checks without evidence', () => {
  const evidence = { protectedPaths: ['scripts/check.mjs'], closerSummary: 'Review fix touches a protected path.' };
  for (const input of [evidence, { ...evidence, failedChecks: [] }]) {
    const refusal = builderOwnedStopRecord(REMEDIATION_PROTECTED_PATHS, input);
    assert.match(refusal.next, /the repair lies in protected path\(s\) "scripts\/check.mjs" outside the PR diff/);
    assert.doesNotMatch(refusal.next, /required checks are red/);
    assert.equal(refusal.missingEvidence.summary, 'The repair lies in protected path(s) "scripts/check.mjs".');
  }
  assert.match(builderOwnedStopRecord(REMEDIATION_PROTECTED_PATHS, null).next, /the repair lies in a protected path/);
});

for (const reason of ['required-checks-failed', REMEDIATION_PROTECTED_PATHS]) {
  test(`${reason}: a protected-path stop is registered, not re-driven on the same head, and reaches the builder`, async t => {
    const sink = [];
    t.after(setUnregisteredStopCodeSink(alert => sink.push(alert)));
    const root = scratch(t);
    closerEnds(root, reason);

    // Registered, and not an infrastructure stop.
    assert.equal(registeredHammerStopOrigin(reason), 'world');
    assert.notEqual(hammerStopOrigin(reason), 'infrastructure');
    assert.equal(sink.length, 0, 'a registered code raises no unregistered-code alert');
    const attempt = lastAttempt(root);
    assert.equal(attempt.reason, reason);
    assert.equal(attempt.stopOrigin, 'world');
    assert.equal(attempt.outcome, 'failed-without-merge');
    assert.equal(attempt.continuation, undefined, 'no same-head re-drive is named');
    assert.notEqual(attempt.reason, UNREGISTERED_STOP_CODE);
    assert.equal(retryableAmaCloserDeferralOutcome(attempt), null);
    assert.equal(classifyCloserOutcome({ reason }).kind, 'real');
    assert.equal(HAMMER_RETRYABLE_READ_OUTCOMES.has(reason), false);

    // The watcher reads a deterministic refusal that records the repair.
    const stop = readHammerStopForHead({ hqRoot: root, repo: REPO, prNumber: PR, headSha: HEAD });
    assert.equal(stop.deterministic, true);
    assert.equal(stop.refusal.repairable, true);
    assert.deepEqual(stop.refusal.missingEvidence.failedChecks, [CHECK]);
    assert.deepEqual(stop.refusal.missingEvidence.protectedPaths, PATHS);

    // Real closure pass: the closer admission holds instead of launching again.
    const launches = [];
    const result = await maybeDispatchAmaClosureFor(closureFixture(root, launches));
    assert.equal(result.dispatched, false, JSON.stringify(result));
    assert.equal(result.reason, 'hammer-stop-awaiting-input-change');
    assert.deepEqual(launches, [], 'no closer launch on the same head');
    assert.equal(result.nextAction.row, 'R05-structural');
    assert.equal(result.nextAction.reason, 'safety-refusal');

    // ...and the existing scoped PR-update route dispatches the builder update.
    const commands = [];
    const recovered = await recoverAmaAutomation(recovery(root, result, commands));
    assert.equal(recovered.recovery.action, 'scoped-repair', JSON.stringify(recovered.recovery));
    const hq = commands.find(call => call[0] === 'hq');
    assert.ok(hq, 'the builder update is dispatched');
    const arg = flag => hq[hq.indexOf(flag) + 1];
    assert.equal(arg('--pr'), String(PR));
    assert.equal(arg('--task-kind'), 'coding');
    assert.equal(arg('--required-outcome'), 'push');
    const brief = readFileSync(arg('--prompt'), 'utf8');
    assert.ok(brief.includes(CHECK), 'the brief names the failing check');
    assert.ok(brief.includes(PATHS[0]), 'the brief names the protected path');
    assert.ok(brief.includes(SUMMARY), 'the brief carries the closer summary');
    assert.match(brief, /own change set/);
    assert.match(brief, /Do not merge/);
  });
}

test('the protected-path stop is registered with a world origin and the protected-path rule is unchanged', () => {
  assert.equal(HAMMER_STOP_ORIGINS['required-checks-failed'], 'world');
  assert.equal(HAMMER_STOP_ORIGINS[REMEDIATION_PROTECTED_PATHS], 'world');
  assert.equal(REMEDIATION_PROTECTED_PATHS, 'remediation-protected-paths');
});

test('a genuine transient stop keeps its registered origin and re-drive', t => {
  t.after(setUnregisteredStopCodeSink(() => {}));
  const root = scratch(t);
  closerEnds(root, 'checkout-timeout', undefined);
  const attempt = lastAttempt(root);
  assert.equal(attempt.stopOrigin, 'infrastructure');
  assert.equal(attempt.outcome, 'deferred');
  assert.equal(attempt.continuation.kind, 'redrive');
  assert.equal(attempt.missingEvidence, undefined);
  assert.equal(attempt.next, undefined);
  assert.equal(readHammerStopForHead({ hqRoot: root, repo: REPO, prNumber: PR, headSha: HEAD }), null,
    'a deferred transient never becomes a hold');
  assert.equal(hammerStopOrigin('required-checks-pending'), 'world');
});

test('an unrelated unregistered code still becomes the retried infrastructure stop', t => {
  t.after(setUnregisteredStopCodeSink(() => {}));
  const root = scratch(t);
  closerEnds(root, 'synthetic-unregistered-stop', undefined);
  const attempt = lastAttempt(root);
  assert.equal(attempt.reason, UNREGISTERED_STOP_CODE);
  assert.equal(attempt.stopOrigin, 'infrastructure');
  assert.equal(attempt.continuation.kind, 'redrive');
});

test('builder handoff evidence is bounded, single-line and carries no raw transport output', t => {
  const root = scratch(t);
  const githubToken = `ghp_${'a'.repeat(36)}`;
  const bearer = 'synthetic/value.with-separators';
  const longCheck = 'checkstatemachinedocumentationprojections';
  const invalidPaths = ['../escape', './scripts/example.mjs', 'scripts/./example.mjs', 'a\nb', 'a"b',
    'arbitrary words', `Authorization: Bearer ${bearer}`, githubToken, `scripts/${githubToken}.log`, 'x'.repeat(60)];
  const raw = `first line\nsecond\tline https://synthetic.invalid/run/1 Authorization: Bearer ${bearer} ${'x'.repeat(60)} ${'y'.repeat(900)}`;
  closerEnds(root, 'required-checks-failed', { failedChecks: [CHECK, longCheck, githubToken, 7, ''],
    protectedPaths: [...PATHS, ...invalidPaths], summary: raw });
  const { missingEvidence, next } = lastAttempt(root);
  assert.equal(missingEvidence.failedChecks[0], CHECK);
  assert.equal(missingEvidence.failedChecks[1], longCheck);
  assert.match(missingEvidence.failedChecks[2], /redacted/i);
  assert.deepEqual(missingEvidence.protectedPaths, PATHS);
  assert.ok(missingEvidence.closerSummary.length <= 400);
  assert.doesNotMatch(missingEvidence.closerSummary, /[\n\t]|https?:|x{32}/);
  const serialized = JSON.stringify({ missingEvidence, next });
  assert.ok(!serialized.includes(githubToken));
  assert.ok(!serialized.includes(bearer));
  assert.match(next, /protected path/);
});

for (const [prior, reason] of [
  [REMEDIATION_PROTECTED_PATHS, 'required-checks-failed'],
  ['required-checks-failed', REMEDIATION_PROTECTED_PATHS],
]) {
  test(`${reason} can add builder details after ${prior} in the same launch`, t => {
    const root = scratch(t);
    const env = auditEnv(root);
    recordHammerEarlyFailure(prior, { env, headSha: HEAD });
    recordHammerEarlyFailure(reason, { env, headSha: HEAD, final: true, builderHandoff: HANDOFF });
    const attempt = lastAttempt(root);
    assert.equal(attempt.reason, reason);
    assert.deepEqual(attempt.missingEvidence.protectedPaths, PATHS);
    assert.deepEqual(readHammerStopForHead({ hqRoot: root, repo: REPO, prNumber: PR, headSha: HEAD })
      .refusal.missingEvidence.failedChecks, [CHECK]);
  });
}

test('red required checks without protected paths make no protected-path claim', t => {
  const root = scratch(t);
  const summary = 'Schema mismatch inside the PR diff';
  closerEnds(root, 'required-checks-failed', { failedChecks: [CHECK], summary });
  const { next, missingEvidence } = lastAttempt(root);
  assert.match(next, /closer cannot repair them/);
  assert.doesNotMatch(next, /protected path|outside the PR diff/);
  assert.doesNotMatch(missingEvidence.summary, /protected path/);
  assert.equal(missingEvidence.closerSummary, summary);
  assert.equal(missingEvidence.protectedPaths, undefined);
});

test('a protected-path stop without a named path still explains the scope restriction', t => {
  const root = scratch(t);
  closerEnds(root, REMEDIATION_PROTECTED_PATHS, { failedChecks: [CHECK] });
  const { next, missingEvidence } = lastAttempt(root);
  assert.match(next, /a protected path outside the PR diff/);
  assert.match(missingEvidence.summary, /a protected path/);
});

test('a stop with no supplied details still records a builder-owned refusal', t => {
  const root = scratch(t);
  closerEnds(root, 'required-checks-failed', null);
  const attempt = lastAttempt(root);
  assert.equal(attempt.outcome, 'failed-without-merge');
  assert.equal(attempt.missingEvidence, undefined);
  const stop = readHammerStopForHead({ hqRoot: root, repo: REPO, prNumber: PR, headSha: HEAD });
  assert.equal(stop.deterministic, true);
  assert.equal(stop.refusal.repairable, true);
});

test('the terminal-audit command records the closer\'s details, and hints at them when omitted', t => {
  const run = (root, ...argv) => spawnSync(process.execPath, ['bin/hammer-terminal-audit.mjs', ...argv], {
    env: { ...process.env, ...auditEnv(root) }, encoding: 'utf8', timeout: 10_000 });
  const withDetails = scratch(t);
  const first = run(withDetails, '--final', 'required-checks-failed', HEAD, JSON.stringify(HANDOFF));
  assert.equal(first.status, 0, first.stderr);
  assert.doesNotMatch(first.stderr, /builder is told only/);
  const recorded = lastAttempt(withDetails);
  assert.equal(recorded.stopOrigin, 'world');
  assert.deepEqual(recorded.missingEvidence.failedChecks, [CHECK]);
  assert.deepEqual(recorded.missingEvidence.protectedPaths, PATHS);
  assert.equal(recorded.missingEvidence.closerSummary, SUMMARY);

  const bare = scratch(t);
  const second = run(bare, '--final', 'required-checks-failed', HEAD);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stderr, /builder is told only the stop reason/);
  assert.equal(lastAttempt(bare).missingEvidence, undefined);
  assert.equal(lastAttempt(bare).outcome, 'failed-without-merge');

  const invalid = scratch(t);
  const third = run(invalid, '--final', 'required-checks-failed', HEAD, '{invalid');
  assert.equal(third.status, 0, third.stderr);
  assert.match(third.stderr, /invalid stop details JSON/);
  assert.equal(lastAttempt(invalid).missingEvidence, undefined);
});
