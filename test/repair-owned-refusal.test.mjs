import test, { mock } from 'node:test';
import os from 'node:os';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { recoverOrphan, isOrphanRecoveryWait } from '../src/ama/orphan-watchdog.mjs';
import { pendingRepairEpoch, reconcileRepairOwner, reserveRepairEpoch } from '../src/repair-epochs.mjs';
import { deriveNextActionSnapshot, nextAction } from '../src/pr-next-action.mjs';

// Simulated timestamps exercise the idle policy independently of host load.
mock.method(os, 'loadavg', () => [0, 0, 0]);

function syntheticDecision(head) {
  const decision = nextAction(deriveNextActionSnapshot({ subjectKey: 'subject-repair-owned', head,
    observedAt: '2026-10-11T16:00:00.000Z', anchors: { firstActionableAt: '2026-10-11T16:00:00.000Z' },
    observations: {
      pr: { state: 'OPEN', headSha: head, mergeable: 'MERGEABLE' },
      reviews: { headSha: head, verdict: 'request-changes', blockingFindingState: 'known', blockingFindingCount: 1,
        nonBlockingFindingState: 'known', nonBlockingFindingCount: 0 },
      checks: { conclusion: 'SUCCESS' }, remediation: { roundsLeft: false },
      leases: { closer: null }, launches: { closer: null }, policy: { autonomousMergeExecutionEnabled: true },
    } }));
  return { ...decision, deadline: null };
}

function setup(t) {
  const rootDir = mkdtempSync(join(tmpdir(), 'repair-owned-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const calls = { launches: [], pages: [] };
  const args = { rootDir, repo: 'example/repo', prNumber: 8086, headSha: 'current',
    candidate: { prState: 'open', headSha: 'current' }, labels: [],
    result: { amaEnabled: true, reason: 'lease-held', nextAction: syntheticDecision('current') },
    reviewStateRow: { review_status: 'posted', reviewer_head_sha: 'current' },
    hasOwnerImpl: async () => ({ owned: false }),
    dispatchHammer: async evidence => { calls.launches.push(evidence); return { dispatched: true, reason: 'launched' }; },
    pageImpl: async (...page) => calls.pages.push(page),
    logger: { log() {}, info() {}, warn() {} } };
  const tick = (minutes, overrides = {}) => recoverOrphan({ ...args,
    now: new Date(Date.UTC(2026, 9, 11, 16, minutes)).toISOString(), ...overrides });
  return { args, calls, tick };
}

function recoveryState(rootDir) {
  const dir = join(rootDir, 'data', 'follow-up-jobs', 'orphan-watchdog');
  const db = new Database(join(dir, readdirSync(dir).find(name => name.endsWith('.db'))), { readonly: true });
  try { return db.prepare('SELECT * FROM heads WHERE head=?').get('current'); }
  finally { db.close(); }
}

test('a repair-owned hammer refusal spends no attempt and never pages', async t => {
  const { args, tick, calls } = setup(t);
  const owned = { dispatchHammer: async () => ({ dispatched: false, skipMergeAgent: true,
    inFlight: true, reason: 'repair-in-place-owned', owner: 'repair-worker' }) };
  await tick(0);
  for (const minute of [15, 16, 17, 18, 19]) {
    assert.equal((await tick(minute, owned)).outcome, 'ama-pending');
  }
  const state = recoveryState(args.rootDir);
  assert.equal(state.attempts, 0);
  assert.deepEqual(JSON.parse(state.outcomes), []);
  assert.equal(JSON.parse(state.evidence).reason, 'repair-in-place-owned');
  assert.equal(calls.pages.length, 0);
  // The refusal is no longer spent: ordinary recovery still launches afterwards.
  await tick(20);
  assert.equal(calls.launches.length, 1);
});

test('a pending repair is observed without running dispatch preflight', async t => {
  const { args, tick, calls } = setup(t);
  const headSha = 'a'.repeat(40);
  const identity = { rootDir: args.rootDir, repo: args.repo, prNumber: args.prNumber, headSha };
  const reservation = reserveRepairEpoch({ ...identity, ownerKey: 'synthetic-repair', cause: 'closure-retry-exhausted' });
  assert.equal(reservation.ok, true);
  const reads = { head: 0, repair: 0 };
  const overrides = { headSha, candidate: { prState: 'open', headSha },
    result: { ...args.result, nextAction: syntheticDecision(headSha) },
    readRepairHead: async () => { reads.head++; return headSha; },
    reconcileRepairOwnerImpl: input => reconcileRepairOwner({ ...input, readImpl: async () => {
      reads.repair++;
      return { ok: true, roots: [], absenceProof: { version: 1, kind: 'canonical-exact-selector-absence' } };
    } }),
  };
  for (const now of ['2026-10-11T16:15:00Z', '2026-10-11T16:15:10Z', '2026-10-11T16:15:30Z']) {
    assert.equal((await tick(15, { ...overrides, now })).outcome, 'ama-pending');
  }
  assert.deepEqual(reads, { head: 2, repair: 2 });
  assert.equal(pendingRepairEpoch(args.rootDir, identity).absentObservations, 2);
  const unavailable = await tick(16, { ...overrides,
    readRepairHead: async () => null,
    reconcileRepairOwnerImpl: () => assert.fail('repair reconciliation requires a current head'),
  });
  assert.equal(unavailable.outcome, 'ama-pending');
  assert.deepEqual(calls.launches, []);
  assert.deepEqual(calls.pages, []);
});

test('other refusal reasons still spend attempts and page at exhaustion', async t => {
  const { args, tick, calls } = setup(t);
  const refused = { dispatchHammer: async () => ({ dispatched: false, skipMergeAgent: true,
    reason: 'final-fix-all-builder-owner' }) };
  await tick(0); await tick(15, refused); await tick(16, refused);
  assert.equal(recoveryState(args.rootDir).attempts, 2);
  assert.equal((await tick(17, refused)).outcome, 'recovery-exhausted');
  assert.equal(calls.pages.length, 1);
  assert.equal(calls.pages[0][1].event, 'ama.orphan_recovery.exhausted');
  assert.deepEqual(calls.pages[0][1].payload.outcomes.map(outcome => outcome.reason),
    ['final-fix-all-builder-owner', 'final-fix-all-builder-owner']);
  // Closure routing keeps its own classification of the reason.
  assert.equal(isOrphanRecoveryWait({ reason: 'repair-in-place-owned' }), false);
});
