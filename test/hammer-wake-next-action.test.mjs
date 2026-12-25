import './helpers/rate-limit-state-isolation.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deriveNextActionSnapshot, nextAction } from '../src/pr-next-action.mjs';
import { closureOwnerShadowEvidence, launchSource } from '../src/pr-next-action-consumer.mjs';
import { resolveSharedNextAction, shadowNextAction } from '../src/pr-next-action-shadow.mjs';
import { hammerWakeAuditPath, requestEligibleHammerWake } from '../src/hammer-wake.mjs';
import { evaluateMergeEligibility } from '../src/ama/merge-eligibility.mjs';
import { writeAmaAuditEntry } from '../src/ama/audit.mjs';

const HEAD = 'a'.repeat(40), OLD = 'b'.repeat(40);
const AT = '2026-01-01T00:00:00.000Z';
const quiet = { log() {}, warn() {} };
const subject = { repo: 'subject-03', prNumber: 3, headSha: HEAD };
const clean = { headSha: HEAD, verdict: 'approved', attestation: 'valid',
  blockingFindingState: 'known', blockingFindingCount: 0,
  nonBlockingFindingState: 'known', nonBlockingFindingCount: 0 };
const terminal = { headSha: HEAD, launchRequestId: 'attempt-1', attempt: 1,
  row: { status: 'succeeded' }, retryChain: [], outcome: 'no-merge', retryable: true };

function pair(observations = {}, observedAt = AT) {
  const snapshot = deriveNextActionSnapshot({ subjectKey: 'subject-03', head: HEAD, observedAt,
    anchors: { firstActionableAt: AT }, observations: {
      pr: { headSha: HEAD, state: 'OPEN', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
      checks: { conclusion: 'SUCCESS' }, reviews: clean, remediation: { roundsLeft: false },
      leases: { closer: null }, launches: { closer: null }, controls: {}, progress: {},
      policy: { strictMode: true, strictNonBlockingRemediation: true, autonomousMergeExecutionEnabled: true }, ...observations } });
  return { snapshot, decision: nextAction(snapshot) };
}

function fixture(t) {
  const rootDir = mkdtempSync(join(tmpdir(), 'nxa-wake-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const calls = [];
  const wake = (shared, options = {}) => requestEligibleHammerWake({ rootDir, ...subject, shared,
    observedAt: AT, nowMs: Date.parse(AT), log: quiet,
    requestWatcherWakeImpl: payload => { calls.push(payload); return { requested: true }; }, ...options });
  return { rootDir, calls, wake };
}

for (const [name, observations, reason, requested] of [
  ['failed required check on exhausted head', { checks: { rollup: [
    { name: 'check-1', status: 'COMPLETED', conclusion: 'FAILURE' }], requiredContexts: ['check-1'] } }, 'ci-red-final', true],
  ['failure without a runner', { checks: { runnerless: [{}] }, remediation: { roundsLeft: true } }, 'ci-runnerless', true],
  ['clean failed CI with a round left', { checks: { conclusion: 'FAILURE' },
    remediation: { roundsLeft: true } }, 'ci-red-clean-verdict', true],
  ['failed CI with a pending remediation job', { checks: { conclusion: 'FAILURE' },
    reviews: { ...clean, verdict: 'request-changes', blockingFindingCount: 1 },
    remediation: { roundsLeft: true, job: { status: 'pending', live: true, headSha: HEAD } } }, 'ci-red', false],
  ['DIRTY', { pr: { headSha: HEAD, state: 'OPEN', mergeable: 'MERGEABLE', mergeStateStatus: 'DIRTY' } }, 'conflict-rebase', true],
  ['blocking final adjudication', { reviews: { ...clean, verdict: 'request-changes', blockingFindingCount: 1 } }, 'review-findings-final', true],
  ['NOTICEHOLD-01 stopped remediation retains remediator wake eligibility', {
    reviews: { ...clean, verdict: 'request-changes', blockingFindingCount: 1 },
    remediation: { roundsLeft: true, job: { status: 'stopped', headSha: HEAD } },
  }, 'review-findings', false],
  ['proven suppressed push', { reviews: { ...clean, headSha: OLD },
    remediation: { finalPush: { headSha: HEAD, suppressed: true } } }, 'suppressed-final-push', true],
  ['unrelated push', { reviews: { ...clean, headSha: OLD },
    remediation: { finalPush: { headSha: OLD, suppressed: true } } }, 'stale-verdict', false],
  ['no push clean head', {}, 'clean-exact-head', true],
  ['disabled execution stays held', { policy: { autonomousMergeExecutionEnabled: false } }, 'merge-execution-disabled', false],
  ['non-blocking findings need final validation', { reviews: { ...clean, verdict: 'comment-only',
    nonBlockingFindingCount: 1 } }, 'review-findings-final', true],
  ['pending checks', { checks: { conclusion: 'PENDING' } }, 'checks-pending', false],
  ['missing required context', { checks: { rollup: [
    { name: 'check-1', status: 'COMPLETED', conclusion: 'SUCCESS' }], requiredContexts: ['check-2'] } }, 'checks-pending', false],
  ['terminal no-merge', { launches: { closer: terminal } }, 'retry-no-merge', true],
  ['unreadable retry chain', { launches: { closer: { ...terminal, retryChainUnreadable: true } } }, 'ownership-unreadable', false],
  ['live retry descendant', { launches: { closer: { ...terminal,
    retryChain: [{ id: 'attempt-2', status: 'running' }] } } }, 'live-owner', false],
  ['sticky merged receipt', { launches: { closer: terminal }, progress: {
    mergeReceipt: { merged: true, headSha: HEAD, path: 'hammer' } } }, 'merge-receipt-unconfirmed', false],
  ['confirmed merged', { pr: { headSha: HEAD, state: 'MERGED' } }, 'merged', false],
  // CLOSERRETRYREFUND-01: a spent cap holds unless the review has zero findings.
  ['retry cap', { reviews: { ...clean, verdict: 'comment-only', nonBlockingFindingCount: 1 },
    policy: { autonomousMergeExecutionEnabled: true, hammerCap: { retryExhausted: true, headSha: HEAD } } }, 'retry-exhausted', false],
  ['retry cap on a zero-finding review', { policy: { autonomousMergeExecutionEnabled: true,
    hammerCap: { retryExhausted: true, headSha: HEAD } } }, 'clean-exact-head', true],
  ['deterministic refusal precedes DIRTY', { controls: { safetyRefusal: { deterministic: true } },
    pr: { headSha: HEAD, state: 'OPEN', mergeStateStatus: 'DIRTY' } }, 'safety-refusal', false],
  ['drain retains repair intent', { checks: { conclusion: 'FAILURE' }, policy: {
    autonomousMergeExecutionEnabled: true, drain: { active: true, epoch: 1 } } }, 'ci-red-final', false],
  ['capacity retains repair intent', { checks: { conclusion: 'FAILURE' }, policy: {
    autonomousMergeExecutionEnabled: true, capacity: { hammer: { inFlight: 2, cap: 2 } } } }, 'ci-red-final', false],
]) test(`shared wake: ${name}`, t => {
  const f = fixture(t), shared = pair(observations);
  assert.equal(shared.decision.reason, reason);
  const result = f.wake(shared, { eligibility: { eligible: !requested, reasons: ['synthetic-legacy-disagreement'] } });
  assert.equal(result.outcome, requested ? 'requested' : 'skipped');
  assert.equal(f.calls.length, Number(requested));
  assert.equal(result.nextAction, shared.decision);
  if (requested) {
    const audit = JSON.parse(readFileSync(result.auditPath, 'utf8'));
    assert.equal(audit.nextAction.decisionKey, shared.decision.decisionKey);
    assert.deepEqual(audit.nextAction.deadline, shared.decision.deadline);
  }
});

test('delivered wake rearms once per reconciled attempt despite unchanged head and later clocks', t => {
  const f = fixture(t);
  assert.equal(f.wake(pair()).outcome, 'requested');
  for (const id of ['attempt-1', 'attempt-2']) {
    const observations = { launches: { closer: { ...terminal, launchRequestId: id } } };
    assert.equal(f.wake(pair(observations)).outcome, 'requested');
    assert.equal(f.wake(pair(observations, '2026-01-01T01:00:00.000Z')).outcome, 'duplicate');
  }
  assert.equal(f.calls.length, 3);
});

test('concurrent duplicate sees the exclusive reservation before transport completes', t => {
  const f = fixture(t), shared = pair();
  let nested;
  assert.equal(f.wake(shared, { requestWatcherWakeImpl: () => {
    nested = f.wake(shared);
    return { requested: true };
  } }).outcome, 'requested');
  assert.equal(nested.outcome, 'duplicate');
  assert.equal(f.calls.length, 0);
});

test('expired unacted wake gets an audited replacement and a fresh admission window', t => {
  const f = fixture(t), shared = pair();
  const first = f.wake(shared);
  const deadlineMs = Date.parse(first.nextAction.deadline.at);
  const second = f.wake(shared, { nowMs: deadlineMs,
    observedAt: new Date(deadlineMs).toISOString() });
  assert.equal(second.outcome, 'requested');
  assert.notEqual(second.wakeAttemptKey, first.wakeAttemptKey);
  const audit = JSON.parse(readFileSync(second.auditPath, 'utf8'));
  assert.equal(audit.supersedes.wakeAttemptKey, first.wakeAttemptKey);
  assert.equal(audit.supersedes.reason, 'expired-without-acting-closer');
  assert.ok(Date.parse(audit.wakeDeadline.at) > deadlineMs);
  assert.equal(JSON.parse(readFileSync(first.auditPath, 'utf8')).outcome, 'requested');
  assert.equal(f.wake(shared, { nowMs: deadlineMs + 1 }).outcome, 'duplicate');
  const third = f.wake(shared, { nowMs: Date.parse(audit.wakeDeadline.at) });
  assert.equal(third.outcome, 'requested');
  assert.notEqual(third.wakeAttemptKey, second.wakeAttemptKey);
  assert.equal(f.calls.length, 3);
});

test('expiry renewal stops after three successors for the same head and attempt', t => {
  const f = fixture(t), shared = pair();
  let record = f.wake(shared);
  for (let renewal = 0; renewal < 3; renewal += 1) {
    const prior = JSON.parse(readFileSync(record.auditPath, 'utf8'));
    record = f.wake(shared, { nowMs: Date.parse(prior.wakeDeadline.at) });
    assert.equal(record.outcome, 'requested');
  }
  const prior = JSON.parse(readFileSync(record.auditPath, 'utf8'));
  const nowMs = Date.parse(prior.wakeDeadline.at);
  for (const delay of [0, 1000]) {
    const exhausted = f.wake(shared, { nowMs: nowMs + delay });
    assert.equal(exhausted.reason, 'wake-expiry-cap-reached');
    assert.equal(exhausted.auditPath, record.auditPath);
  }
  assert.equal(f.calls.length, 4);
});

test('first wake from an overdue decision dedupes for a fresh admission budget', t => {
  const f = fixture(t), shared = pair();
  const nowMs = Date.parse(shared.decision.deadline.at) + 60_000;
  const first = f.wake(shared, { nowMs });
  const audit = JSON.parse(readFileSync(first.auditPath, 'utf8'));
  assert.equal(audit.wakeDeadline.anchoredAt, new Date(nowMs).toISOString());
  assert.equal(Date.parse(audit.wakeDeadline.at), nowMs + shared.decision.deadline.budgetMs);
  assert.deepEqual(audit.nextAction.deadline, shared.decision.deadline);
  assert.equal(audit.supersedes, undefined);
  assert.equal(f.wake(shared, { nowMs: nowMs + 1 }).outcome, 'duplicate');
  assert.equal(f.wake(shared, { nowMs: Date.parse(audit.wakeDeadline.at) }).outcome, 'requested');
  assert.equal(f.calls.length, 2);
});

test('unexpired wake still dedupes up to its admission deadline', t => {
  const f = fixture(t), shared = pair();
  const first = f.wake(shared);
  assert.equal(f.wake(shared, { nowMs: Date.parse(first.nextAction.deadline.at) - 1 }).outcome, 'duplicate');
  assert.equal(f.calls.length, 1);
});

for (const [launches, executed] of [[undefined, false], [{ state: 'unknown', value: null }, false],
  [{ state: 'unknown', value: null }, true]]) {
  test(`overdue daemon wake with ${launches?.state ?? 'absent'} launch observation ${executed ? 'keeps execution dedupe' : 'rearms once'}`, t => {
    const f = fixture(t), shared = pair({ launches });
    assert.equal(shared.decision.action, 'daemon-merge');
    const first = f.wake(shared);
    const deadlineMs = Date.parse(JSON.parse(readFileSync(first.auditPath, 'utf8')).wakeDeadline.at);
    // A result from before this request does not satisfy this wake.
    writeAmaAuditEntry({ hqRoot: f.rootDir, ...subject,
      now: new Date(Date.parse(AT) + (executed ? 1 : -1)).toISOString(),
      attempt: { path: 'daemon-merge', outcome: 'deferred', reason: 'synthetic-defer' } });
    assert.equal(f.wake(shared, { nowMs: deadlineMs - 1 }).reason, 'wake-already-recorded');
    const expired = f.wake(shared, { nowMs: deadlineMs });
    assert.equal(expired.outcome, executed ? 'duplicate' : 'requested');
    assert.equal(f.wake(shared, { nowMs: deadlineMs + 1 }).auditPath, expired.auditPath);
    if (!executed) {
      writeAmaAuditEntry({ hqRoot: f.rootDir, ...subject, now: new Date(deadlineMs + 1).toISOString(),
        attempt: { path: 'daemon-merge', outcome: 'deferred', reason: 'synthetic-defer' } });
      const renewedDeadline = Date.parse(JSON.parse(readFileSync(expired.auditPath, 'utf8')).wakeDeadline.at);
      for (const nowMs of [deadlineMs + 2, renewedDeadline]) {
        const duplicate = f.wake(shared, { nowMs });
        assert.equal(duplicate.outcome, 'duplicate');
        assert.equal(duplicate.auditPath, expired.auditPath);
      }
    }
    assert.equal(f.calls.length, executed ? 1 : 2);
  });
}

test('concurrent expired wake callers elect one replacement reservation', t => {
  const f = fixture(t), shared = pair();
  const first = f.wake(shared), nowMs = Date.parse(first.nextAction.deadline.at);
  let nested;
  const replacement = f.wake(shared, { nowMs, requestWatcherWakeImpl: () => {
    nested = f.wake(shared, { nowMs });
    return { requested: true };
  } });
  assert.equal(replacement.outcome, 'requested');
  assert.equal(nested.outcome, 'duplicate');
  assert.equal(nested.wakeAttemptKey, replacement.wakeAttemptKey);
});

for (const [name, launches] of [
  ['terminal closer', { closer: terminal }],
  ['live closer', { closer: { ...terminal, row: { status: 'running' } } }],
  ['parked closer', { closer: { ...terminal, row: { status: 'pending' } } }],
  ['live descendant', { closer: { ...terminal, retryChain: [{ id: 'child', status: 'running' }] } }],
  ['unreadable descendants', { closer: { ...terminal, retryChainUnreadable: true } }],
  ['unreadable descendants with a root probe', { closer: { ...terminal, retryChainUnreadable: true,
    probe: { ok: true, row: { status: 'succeeded' } } } }],
  ['quota resume pending', { closer: { ...terminal, row: { status: 'failed',
    failure_class: 'worker_killed', worker_killed_cause: 'provider_quota_exhausted' } } }],
]) test(`expired wake respects ${name} evidence`, t => {
  const f = fixture(t), initial = pair({ launches });
  // Preserve dispatch intent to exercise the transport's independent ownership
  // check against an old decision and newly enriched ledger evidence.
  const shared = { ...initial, decision: pair().decision };
  const first = f.wake(shared);
  const result = f.wake(shared, { nowMs: Date.parse(first.nextAction.deadline.at) });
  assert.equal(result.outcome, name === 'terminal closer' ? 'requested' : 'duplicate');
});

for (const source of ['launches', 'leases']) test(`expired wake retains dedupe with unreadable ${source}`, t => {
  const f = fixture(t), initial = pair();
  const shared = { ...initial, snapshot: { ...initial.snapshot, observations: {
    ...initial.snapshot.observations, [source]: { state: 'error', value: null },
  } } };
  const first = f.wake(shared);
  assert.equal(f.wake(shared, { nowMs: Date.parse(first.nextAction.deadline.at) }).outcome, 'duplicate');
});

test('unknown leases and unknown launches on the hammer route retain the existing wake', t => {
  for (const [source, initial] of [['leases', pair()], ['launches', pair({ checks: { conclusion: 'FAILURE' } })]]) {
    const f = fixture(t);
    const shared = { ...initial, snapshot: { ...initial.snapshot, observations: {
      ...initial.snapshot.observations, [source]: { state: 'unknown', value: null },
    } } };
    const first = f.wake(shared);
    assert.equal(first.outcome, 'requested');
    const expired = f.wake(shared, { nowMs: Date.parse(first.nextAction.deadline.at) });
    assert.equal(expired.outcome, 'duplicate');
    assert.equal(expired.auditPath, first.auditPath);
  }
});

test('completed fleet retry descendants advance identity without depending on row order or timestamps', t => {
  const f = fixture(t);
  const run = retryChain => f.wake(pair({ launches: { closer: { ...terminal, retryChain } } }));
  assert.equal(run([]).outcome, 'requested');
  const child = { launch_request_id: 'attempt-2', status: 'failed' };
  assert.equal(run([child]).outcome, 'requested');
  assert.equal(run([{ ...child, updated_at: AT }]).outcome, 'duplicate');
  const descendant = { launch_request_id: 'attempt-3', status: 'succeeded' };
  assert.equal(run([child, descendant]).outcome, 'requested');
  assert.equal(run([descendant, child]).outcome, 'duplicate');
  assert.equal(f.calls.length, 3);
});

for (const idKey of ['launch_request_id', 'launchRequestId', 'id']) {
  test(`completed retry identity accepts ${idKey} and deduplicates across representations`, t => {
    const f = fixture(t);
    const run = retryChain => f.wake(pair({ launches: { closer: { ...terminal, retryChain } } }));
    assert.equal(run([]).outcome, 'requested');
    assert.equal(run([{ [idKey]: 'attempt-2', status: 'succeeded' }]).outcome, 'requested');
    for (const alias of ['launch_request_id', 'launchRequestId', 'id']) {
      assert.equal(run([{ [alias]: 'attempt-2', status: 'succeeded' }]).outcome, 'duplicate');
    }
    assert.equal(run([{ [idKey]: 'attempt-2', status: 'succeeded' },
      { [idKey]: 'attempt-3', status: 'failed' }]).outcome, 'requested');
    assert.equal(f.calls.length, 3);
  });
}

test('transport failure retries through the existing bounded election on the same attempt', t => {
  const f = fixture(t), shared = pair({ launches: { closer: terminal } });
  const failed = f.wake(shared, { requestWatcherWakeImpl: () => { throw new Error('synthetic transport error'); } });
  assert.equal(failed.outcome, 'failed');
  assert.equal(failed.retryable, true);
  assert.equal(f.wake(shared).outcome, 'requested');
  assert.equal(f.wake(shared).outcome, 'duplicate');
  assert.equal(f.calls.length, 1);
});

test('wake uses copied evidence and cannot consume a different head generation', t => {
  const f = fixture(t), shared = pair();
  assert.equal(Object.isFrozen(shared.snapshot.observations), true);
  assert.equal(f.wake(shared, { headSha: OLD }).outcome, 'skipped');
  assert.equal(f.calls.length, 0);
});

test('shared enrichment keeps policy constraints, runnerless evidence, semantic proof and one decision across consumers', async () => {
  const pass = pair({ checks: { runnerless: [{}] }, policy: { drain: { active: true } },
    progress: { contentProof: { kind: 'context-only-rebase', semantic: true, fromHead: OLD, toHead: HEAD } } }).snapshot;
  const shared = await resolveSharedNextAction({ passSnapshot: pass,
    evidence: closureOwnerShadowEvidence({ currentHead: HEAD, lease: null, roundsLeft: false,
      checks: 'SUCCESS', reviewState: clean }, { autonomousMergeExecutionEnabled: true }) });
  assert.equal(shared.decision.reason, 'ci-runnerless');
  assert.equal(shared.decision.queue.deferredBy, 'drain');
  assert.equal(shared.snapshot.observations.progress.value.contentProof.semantic, true);
  const shadow = await shadowNextAction({ passSnapshot: pass, env: {}, sink() {}, now: () => Date.parse(AT) });
  assert.equal(shadow.decision, shared.decision);
});

test('sticky succeeded lease and receipt survive stale terminal process projection', async () => {
  for (const input of [
    { lease: { status: 'terminal', terminalOutcome: 'succeeded', headSha: HEAD } },
    { lease: null, launchRecord: { outcome: 'succeeded' } },
  ]) {
    const shared = await resolveSharedNextAction({ passSnapshot: pair({ launches: { closer: terminal } }).snapshot,
      evidence: closureOwnerShadowEvidence({ ...input, currentHead: HEAD, roundsLeft: false, checks: 'FAILURE',
        reviewState: clean }, { autonomousMergeExecutionEnabled: true }) });
    assert.equal(shared.decision.reason, 'merge-receipt-unconfirmed');
  }
});

test('a retained dispatch receipt supplies retry identity after terminal lease removal', async () => {
  const evidence = closureOwnerShadowEvidence({ currentHead: HEAD, lease: null, roundsLeft: false,
    reviewState: clean, launchRecord: { launchRequestId: 'attempt-1' } }, { rootDir: 'synthetic-root',
    autonomousMergeExecutionEnabled: true });
  assert.equal(typeof evidence.readLaunches, 'function');
  let reads = 0;
  evidence.readLaunches = async () => {
    reads++;
    return launchSource({ state: 'complete', value: { terminal: true, launchRequestId: 'attempt-1',
      launch: { status: 'succeeded' }, retryChain: [] } }, { headSha: HEAD }, {});
  };
  const shared = await resolveSharedNextAction({ passSnapshot: pair().snapshot, evidence });
  assert.equal(reads, 1);
  assert.equal(shared.decision.reason, 'retry-no-merge');
  assert.equal(shared.snapshot.observations.launches.value.closer.launchRequestId, 'attempt-1');
});

for (const state of ['unknown', 'error', 'throw']) test(`retained receipt survives ${state} descendant reads without a lease`, async t => {
  const f = fixture(t);
  const evidence = closureOwnerShadowEvidence({ currentHead: HEAD, lease: null, roundsLeft: false,
    checks: 'FAILURE', reviewState: clean, launchRecord: { launchRequestId: 'attempt-1' } }, {
    rootDir: 'synthetic-root', autonomousMergeExecutionEnabled: true });
  evidence.readLaunches = async () => {
    if (state === 'throw') throw new Error('synthetic ledger error');
    return { state, value: null, provenance: { sourceRef: 'synthetic-ledger' } };
  };
  const shared = await resolveSharedNextAction({ passSnapshot: pair().snapshot, evidence });
  assert.equal(shared.decision.reason, 'ownership-unreadable');
  assert.equal(shared.snapshot.observations.launches.provenance.ledgerReadState, state === 'throw' ? 'error' : state);
  assert.equal(f.wake(shared).outcome, 'skipped');
  assert.equal(f.calls.length, 0);
});

test('red CI and conflict wakes grant no merge permission', t => {
  const f = fixture(t);
  for (const [checks, mergeable, mergeStateStatus] of [
    [[{ name: 'check-1', status: 'COMPLETED', conclusion: 'FAILURE' }], 'MERGEABLE', 'CLEAN'],
    [[{ name: 'check-1', status: 'COMPLETED', conclusion: 'SUCCESS' }], 'CONFLICTING', 'DIRTY'],
  ]) {
    const shared = pair({ checks: { rollup: checks },
      pr: { headSha: HEAD, state: 'OPEN', mergeable, mergeStateStatus } });
    assert.equal(shared.decision.action, 'hammer');
    assert.ok(['requested', 'duplicate'].includes(f.wake(shared).outcome));
    const permission = evaluateMergeEligibility({ verdict: 'settled-success', leaseHeld: true,
      candidateHead: HEAD, validatedHead: HEAD, requiredChecks: checks, mergeable, mergeStateStatus,
      prState: 'OPEN', branchProtectionRequired: false });
    assert.equal(permission.eligible, false);
    assert.ok(permission.reasons.includes(mergeable === 'CONFLICTING' ? 'pr-not-mergeable' : 'ci-not-green'));
  }
});

test('audit path binds retry identity independently of decision reason and deadline', () => {
  assert.notEqual(hammerWakeAuditPath('synthetic-root', { ...subject, wakeAttemptKey: 'attempt-1' }),
    hammerWakeAuditPath('synthetic-root', { ...subject, wakeAttemptKey: 'attempt-2' }));
});

test('terminal reclaim wakes the next lease generation even with the dead launch retained', t => {
  const f = fixture(t);
  const shared = acquiredAt => pair({ launches: { closer: terminal },
    leases: { closer: { headSha: HEAD, status: 'terminal', acquiredAt } } });
  const first = shared(AT);
  assert.equal(f.wake(first).outcome, 'requested');
  assert.equal(f.wake(first).outcome, 'duplicate');
  const replacement = shared('2026-01-01T00:01:00.000Z');
  assert.equal(f.wake(replacement).outcome, 'requested');
  assert.equal(f.wake(replacement).outcome, 'duplicate');
  assert.equal(f.calls.length, 2);
});
