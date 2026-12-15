import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handoffExactHead, handoffHammerReview } from '../bin/hammer-review-handoff.mjs';
import { readAmaAuditEntry } from '../src/ama/audit.mjs';
import { acquireAmaCloserLease, readAmaCloserLease, updateAmaCloserLease } from '../src/ama/closer-lease.mjs';
import { recordHammerEarlyFailure } from '../src/ama/hammer-terminal-audit.mjs';
import { ensureReviewStateSchema, getReviewRow, openReviewStateDb } from '../src/review-state.mjs';

const oldHead = 'a'.repeat(40), headSha = 'b'.repeat(40);

test('an exact-head review handoff writes one terminal publication audit for the hammer launch', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-publication-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { rootDir, repo: 'fixture/repo', prNumber: 42 };
  const launchRequestId = 'lrq_fixture';
  const source = { ...identity, headSha: oldHead };
  const db = openReviewStateDb(rootDir);
  t.after(() => db.close());
  ensureReviewStateSchema(db);
  db.prepare(`INSERT INTO reviewed_prs(repo, pr_number, reviewer, reviewed_at, pr_state,
    review_status, reviewer_head_sha, revision_ref) VALUES (?,?,?,'2026-01-01','open','posted',?,?)`)
    .run(identity.repo, identity.prNumber, 'fixture-reviewer', oldHead, oldHead);
  acquireAmaCloserLease(source);
  updateAmaCloserLease({ ...source, status: 'dispatched', lrqId: launchRequestId });
  const hqRoot = join(rootDir, 'hq');
  const args = { ...identity, cwd: rootDir, reviewedHead: oldHead,
    env: { AGENT_OS_HQ_ROOT: hqRoot, HQ_LAUNCH_REQUEST_ID: launchRequestId } };
  await assert.rejects(handoffExactHead({ ...args, headSha: oldHead,
    fetchPr: async () => ({ headSha: oldHead, state: 'OPEN', isDraft: false }) }), /lost its PR or launch binding/);
  assert.equal(readAmaAuditEntry(hqRoot, identity.repo, identity.prNumber, oldHead), null);

  for (let attempt = 0; attempt < 2; attempt++) {
    assert.deepEqual(await handoffExactHead({ ...args, headSha,
      fetchPr: async () => ({ headSha, state: 'OPEN', isDraft: false, baseRefName: 'main' }) }),
    { outcome: 'exact-head-review-required', headSha });
  }
  const row = getReviewRow(db, identity);
  assert.equal(row.revision_ref, headSha);
  assert.equal(row.review_status, 'pending');
  assert.equal(readAmaCloserLease(rootDir, { ...identity, headSha }).status, 'handed-to-review');
  recordHammerEarlyFailure('procedure-step-failed', { headSha, env: { ...args.env,
    HAM_REPO: identity.repo, HAM_PR_NUMBER: String(identity.prNumber) } });
  const audit = readAmaAuditEntry(hqRoot, identity.repo, identity.prNumber, headSha);
  assert.equal(audit.headSha, headSha);
  assert.equal(audit.status, 'superseded');
  assert.equal(audit.attempts.length, 1);
  assert.equal(audit.attempts[0].outcome, 'published-awaiting-exact-head-review');
  assert.equal(audit.attempts[0].launchRequestId, launchRequestId);
});

test('an early failure with only AGENT_OS_HQ_ROOT writes its launch audit there', t => {
  const hqRoot = mkdtempSync(join(tmpdir(), 'hammer-early-failure-'));
  t.after(() => rmSync(hqRoot, { recursive: true, force: true }));
  const launchRequestId = 'lrq_early_fixture';
  const env = { AGENT_OS_HQ_ROOT: hqRoot, HQ_LAUNCH_REQUEST_ID: launchRequestId,
    HAM_REPO: 'fixture/repo', HAM_PR_NUMBER: '42' };
  recordHammerEarlyFailure('head-changed', { headSha, env });
  const audit = readAmaAuditEntry(hqRoot, env.HAM_REPO, Number(env.HAM_PR_NUMBER), headSha);
  assert.equal(audit.status, 'failed-without-merge');
  assert.equal(audit.attempts[0].reason, 'head-changed');
  assert.equal(audit.attempts[0].launchRequestId, launchRequestId);
});

for (const dispatchHead of [headSha, oldHead]) {
  test(`HAMNOREREVIEW-01 old prompt releases ${dispatchHead === headSha ? 'current' : 'rekeyed'} lease for another hammer`, async t => {
    const rootDir = mkdtempSync(join(tmpdir(), 'hammer-retry-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const identity = { rootDir, repo: 'fixture/repo', prNumber: 42, headSha };
    acquireAmaCloserLease({ ...identity, headSha: dispatchHead });
    updateAmaCloserLease({ ...identity, headSha: dispatchHead, status: 'dispatched', lrqId: 'hammer-run' });
    assert.deepEqual(await handoffHammerReview({ ...identity,
      requestBoundedReviewImpl: () => assert.fail('old prompts cannot request review') }),
    { outcome: 'hammer-retry-required', headSha });
    const lease = readAmaCloserLease(rootDir, identity);
    assert.equal(lease.status, 'terminal');
    assert.equal(lease.terminalOutcome, 'failed-without-merge');
    assert.equal(lease.lrqId, 'hammer-run');
  });
}
