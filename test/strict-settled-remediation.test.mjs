// STRICTSETTLED-01: the watcher released a pending remediation job as
// `settled-clean` for any non-critical comment-only review, while merge
// authority's strict mode (default on) still routed that review's non-blocking
// findings to remediation. The closer then waited on `remediation-job-missing`
// with no actor able to recreate the job.
//
// These pin one predicate for "settled clean" across the watcher release and
// merge authority, and the closer's once-per-head job recreation.

import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

import {
  claimNextFollowUpJob,
  createFollowUpJob,
  getFollowUpJobDir,
  isSettledReviewJob,
  markFollowUpJobStopped,
  readFollowUpJob,
} from '../src/follow-up-jobs.mjs';
import {
  isSettledCleanFollowUpJob,
  resolveMergeAuthorityStrictMode,
  shouldDeferReviewForActiveFollowUp,
  stopTerminalPendingFollowUpJob,
} from '../src/follow-up-active-defer.mjs';
import { isDaemonMergeReviewAllowed } from '../src/ama/daemon-merge.mjs';
import { amaClosureNeedsTerminalRemediation } from '../src/ama/dispatch-closer.mjs';
import { classifyFollowUpCriticality } from '../src/follow-up-jobs.mjs';
import { recreateMissingRemediationJob } from '../src/remediation-job-missing-recovery.mjs';
import { ensureReviewStateSchema, openReviewStateDb } from '../src/review-state.mjs';
import { loadDomainConfig } from '../src/domain-config.mjs';

const REPO = 'example-org/example-repo';
const HEAD = '1'.repeat(40);
const NEXT_HEAD = '2'.repeat(40);
const AT = '2026-01-01T00:00:00.000Z';

test('security-domain advisories keep the hammer remediation mandate', () => {
  const rootDir = fileURLToPath(new URL('../', import.meta.url));
  const security = loadDomainConfig(rootDir, 'code-pr-security').mergeAuthority;
  const ordinary = loadDomainConfig(rootDir, 'code-pr').mergeAuthority;
  const known = { trace: { verdict: { nonBlockingFindings: { known: true, count: 1 } } } };
  const waived = { trace: { finalHammer: { active: true, waived: ['non-blocking-findings-unknown'] } } };
  for (const verdict of [known, waived]) {
    assert.equal(amaClosureNeedsTerminalRemediation(verdict, security), true);
    assert.equal(amaClosureNeedsTerminalRemediation(verdict, ordinary), false);
  }
});

const NON_BLOCKING_FINDING = `- **Rename a helper for clarity**
  - **File:** \`src/example.mjs\`
  - **Lines:** \`12\`
  - **Problem:** the name hides the side effect.
  - **Why it matters:** readers miss the write.
  - **Recommended fix:** rename it.`;

function reviewBody({ verdict, nonBlocking = '- None.' }) {
  return [
    '## Summary',
    'Synthetic review for the strict settled-clean predicate.',
    '',
    '## Blocking issues',
    '- None.',
    '',
    '## Non-blocking issues',
    nonBlocking,
    '',
    '## Verdict',
    verdict,
  ].join('\n');
}

const COMMENT_ONLY_WITH_FINDING = reviewBody({ verdict: 'Comment only', nonBlocking: NON_BLOCKING_FINDING });
const APPROVED_CLEAN = reviewBody({ verdict: 'Approved' });

test('code-pr expands home-relative clone references with an optional absolute override', (t) => {
  const envKey = 'ADVERSARIAL_CLONE_REFERENCE_HOME';
  const previous = process.env[envKey];
  t.after(() => {
    if (previous === undefined) delete process.env[envKey];
    else process.env[envKey] = previous;
  });
  const rootDir = fileURLToPath(new URL('../', import.meta.url));
  const referencePath = 'agent-os-hq/adversarial-review/clone-references/adversarial-review.git';
  const readReference = () => loadDomainConfig(rootDir, 'code-pr')
    .remediationCloneReferences['laceyenterprises/adversarial-review'];

  delete process.env[envKey];
  assert.equal(readReference(), join(homedir(), referencePath));
  process.env[envKey] = join(tmpdir(), 'shared-service-home');
  assert.equal(readReference(), join(process.env[envKey], referencePath));
  process.env[envKey] = 'relative-home';
  assert.throws(readReference, /ADVERSARIAL_CLONE_REFERENCE_HOME must be an absolute path/);
});

function fixture(t, { body, prNumber = 41, maxRemediationRounds = 2 }) {
  const rootDir = mkdtempSync(join(tmpdir(), 'strict-settled-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const created = createFollowUpJob({
    branch: 'fixture/remediation',
    rootDir,
    repo: REPO,
    prNumber,
    reviewerModel: 'claude',
    linearTicketId: null,
    revisionRef: HEAD,
    reviewBody: body,
    reviewPostedAt: AT,
    critical: false,
    maxRemediationRounds,
  });
  return { rootDir, created, prNumber };
}

const policy = strictNonBlockingRemediation => () => ({ strictNonBlockingRemediation });

function recordDomain(rootDir, prNumber, domainId = null) {
  const db = openReviewStateDb(rootDir);
  ensureReviewStateSchema(db);
  db.prepare(`INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,pr_state,revision_ref,domain_id)
    VALUES (?,?,?,'codex','open',?,?)`).run(REPO, prNumber, AT, HEAD, domainId);
  db.close();
}

test('explicit findings policy takes precedence over rootDir domain lookup', t => {
  const { rootDir, created, prNumber } = fixture(t, { body: COMMENT_ONLY_WITH_FINDING });
  recordDomain(rootDir, prNumber);
  const job = readFollowUpJob(created.jobPath);
  assert.equal(isSettledReviewJob(job, { rootDir, loadPolicyImpl: policy(false) }), true);
  let policyReads = 0;
  assert.equal(isSettledReviewJob(job, { rootDir, strictNonBlockingRemediation: true,
    loadPolicyImpl: () => { policyReads++; return { strictNonBlockingRemediation: false }; } }), false);
  assert.equal(policyReads, 0);
  for (const job of [null, undefined]) {
    assert.equal(isSettledReviewJob(job, { rootDir }), false);
  }
});

test('watcher settled-clean uses merge authority predicate for every classification', () => {
  for (const body of [COMMENT_ONLY_WITH_FINDING, APPROVED_CLEAN, reviewBody({ verdict: 'Comment only' })]) {
    const classification = classifyFollowUpCriticality(body);
    for (const strictNonBlockingRemediation of [true, false]) {
      assert.equal(
        isSettledCleanFollowUpJob({ reviewBody: body }, { strictNonBlockingRemediation }),
        isDaemonMergeReviewAllowed(classification, { strictNonBlockingRemediation }),
        `strictNonBlockingRemediation=${strictNonBlockingRemediation} must agree with merge authority for ${classification.verdict}`,
      );
    }
  }
});

test('strict on: a comment-only review with a non-blocking finding keeps its remediation job pending', t => {
  const { rootDir, created, prNumber } = fixture(t, { body: COMMENT_ONLY_WITH_FINDING });
  const latest = { job: readFollowUpJob(created.jobPath), jobPath: created.jobPath };

  const released = stopTerminalPendingFollowUpJob({
    rootDir, latest, currentRevisionRef: HEAD, stoppedAt: AT, loadPolicyImpl: policy(true),
  });
  assert.equal(released, null, 'strict mode owes remediation; the job must not be released');

  // The production entry point resolves strict mode itself (default on).
  const decision = shouldDeferReviewForActiveFollowUp({
    rootDir, repo: REPO, prNumber, currentRevisionRef: HEAD, nowMs: Date.parse(AT) + 1_000,
    log: { info() {} },
  });
  assert.equal(decision.defer, true);
  assert.equal(decision.latestJobStatus, 'pending');
  assert.equal(existsSync(created.jobPath), true, 'the pending job stays queued for the follow-up daemon');
});

test('strict off: the same comment-only review is released as settled-clean as before', t => {
  const { rootDir, created, prNumber } = fixture(t, { body: COMMENT_ONLY_WITH_FINDING });
  recordDomain(rootDir, prNumber);
  const latest = { job: readFollowUpJob(created.jobPath), jobPath: created.jobPath };

  const released = stopTerminalPendingFollowUpJob({
    rootDir, latest, currentRevisionRef: HEAD, stoppedAt: AT, loadPolicyImpl: policy(false),
  });
  assert.equal(released?.job?.status, 'stopped');
  assert.equal(released.job.remediationPlan?.stop?.code, 'settled-clean');
});

for (const domainId of ['code-pr', 'research-finding', 'code-pr-security']) {
  test(`${domainId}: watcher and follow-up claim agree on advisory remediation`, t => {
    const { rootDir, created, prNumber } = fixture(t, { body: COMMENT_ONLY_WITH_FINDING });
    mkdirSync(join(rootDir, 'domains'));
    copyFileSync(new URL(`../domains/${domainId}.json`, import.meta.url), join(rootDir, 'domains', `${domainId}.json`));
    const db = openReviewStateDb(rootDir);
    try {
      ensureReviewStateSchema(db);
      db.prepare(`INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,pr_state,revision_ref,domain_id)
        VALUES (?,?,?,'codex','open',?,?)`).run(REPO, prNumber, AT, HEAD, domainId);
    } finally {
      db.close();
    }
    const strict = domainId === 'code-pr-security';
    const job = readFollowUpJob(created.jobPath);
    assert.equal(resolveMergeAuthorityStrictMode({ rootDir, repo: REPO, prNumber }), strict);
    const released = stopTerminalPendingFollowUpJob({ rootDir, currentRevisionRef: HEAD,
      latest: { job, jobPath: created.jobPath }, markStoppedImpl: () => ({ job: { ...job, status: 'stopped' } }) });
    assert.equal(Boolean(released), !strict);

    const claimed = claimNextFollowUpJob({ rootDir, claimedAt: AT, returnStopped: true });
    if (strict) {
      assert.equal(claimed.job.status, 'in_progress');
    } else {
      assert.equal(claimed.reason, 'no-remediation-required');
      assert.equal(claimed.job.remediationPlan.currentRound, 0);
    }
  });
}

test('approved with zero findings is released under strict mode', t => {
  const { rootDir, created } = fixture(t, { body: APPROVED_CLEAN });
  const latest = { job: readFollowUpJob(created.jobPath), jobPath: created.jobPath };

  const released = stopTerminalPendingFollowUpJob({
    rootDir, latest, currentRevisionRef: HEAD, stoppedAt: AT, loadPolicyImpl: policy(true),
  });
  assert.equal(released?.job?.status, 'stopped');
  assert.equal(released.job.remediationPlan?.stop?.code, 'settled-clean');
});

test('missing domain evidence fails closed; only an existing legacy row defaults to code-pr', t => {
  const { rootDir, prNumber } = fixture(t, { body: COMMENT_ONLY_WITH_FINDING });
  const loadPolicyImpl = ({ domainId }) => {
    assert.equal(domainId, 'code-pr');
    return { strictNonBlockingRemediation: false };
  };
  const args = { rootDir, repo: REPO, prNumber, loadPolicyImpl };
  assert.equal(resolveMergeAuthorityStrictMode(args), true, 'missing database');
  recordDomain(rootDir, prNumber);
  assert.equal(resolveMergeAuthorityStrictMode({ ...args, repo: null }), true);
  assert.equal(resolveMergeAuthorityStrictMode({ ...args, prNumber: null }), true);
  assert.equal(resolveMergeAuthorityStrictMode({ ...args, prNumber: prNumber + 1 }), true);
  assert.equal(resolveMergeAuthorityStrictMode(args), false, 'legacy row with null domain');
  assert.equal(resolveMergeAuthorityStrictMode({ ...args,
    loadPolicyImpl: () => { throw new Error('synthetic policy read failure'); } }), true);
});

test('domain lookup tolerates a brief SQLite exclusive lock', async t => {
  const { rootDir, prNumber } = fixture(t, { body: COMMENT_ONLY_WITH_FINDING });
  recordDomain(rootDir, prNumber);
  const ready = new SharedArrayBuffer(4);
  const worker = new Worker(`
    const { workerData } = require('node:worker_threads');
    const Database = require('better-sqlite3');
    const db = new Database(workerData.path);
    db.pragma('journal_mode = DELETE');
    db.exec('BEGIN EXCLUSIVE');
    const ready = new Int32Array(workerData.ready);
    Atomics.store(ready, 0, 1);
    Atomics.notify(ready, 0);
    Atomics.wait(ready, 0, 1, 150);
    db.exec('ROLLBACK');
    db.close();
  `, { eval: true, workerData: { path: join(rootDir, 'data', 'reviews.db'), ready } });
  t.after(() => worker.terminate());
  const exited = new Promise((resolve, reject) => {
    worker.once('error', reject);
    worker.once('exit', code => code === 0 ? resolve() : reject(new Error(`lock worker exited ${code}`)));
  });
  Atomics.wait(new Int32Array(ready), 0, 0, 5000);
  assert.equal(Atomics.load(new Int32Array(ready), 0), 1, 'worker acquired lock');
  assert.equal(resolveMergeAuthorityStrictMode({ rootDir, repo: REPO, prNumber,
    loadPolicyImpl: policy(false) }), false, 'read succeeds after the brief lock instead of falling back to strict');
  await exited;
});

function releasedAsSettled(t, body = COMMENT_ONLY_WITH_FINDING) {
  const f = fixture(t, { body });
  const stopped = markFollowUpJobStopped({
    rootDir: f.rootDir, jobPath: f.created.jobPath, stoppedAt: AT, stopCode: 'settled-clean',
    sourceStatus: 'pending', commentDeliveryExemption: 'interrupted-without-reconciled-reply',
    stopReason: 'Released pending follow-up job before reviewer defer: settled-clean.',
  });
  assert.equal(stopped.job.status, 'stopped');
  return { ...f, stoppedPath: stopped.jobPath };
}

test('remediation-job-missing recreates exactly one job per head', t => {
  const { rootDir, prNumber, stoppedPath } = releasedAsSettled(t);
  const args = { rootDir, repo: REPO, prNumber, headSha: HEAD, strictNonBlockingRemediation: true, now: '2026-01-01T00:10:00.000Z' };

  const first = recreateMissingRemediationJob(args);
  assert.equal(first.recreated, true, JSON.stringify(first));
  assert.equal(first.previousStopCode, 'settled-clean');
  const pendingPath = join(getFollowUpJobDir(rootDir, 'pending'), basename(stoppedPath));
  const pending = readFollowUpJob(pendingPath);
  assert.equal(pending.status, 'pending');
  assert.equal(pending.revisionRef, HEAD);
  assert.deepEqual(pending.remediationJobMissingRecovery,
    { headSha: HEAD, recreatedAt: args.now, previousStopCode: 'settled-clean' });
  assert.equal(isSettledCleanFollowUpJob(pending, { strictNonBlockingRemediation: true }), false);

  // While the recreated job is live, a second report does nothing.
  assert.deepEqual(recreateMissingRemediationJob(args),
    { recreated: false, reason: 'latest-job-pending', jobId: pending.jobId });

  // Released again on the same head: bounded, never recreated twice.
  markFollowUpJobStopped({
    rootDir, jobPath: pendingPath, stoppedAt: '2026-01-01T00:20:00.000Z', stopCode: 'settled-clean',
    sourceStatus: 'pending', commentDeliveryExemption: 'interrupted-without-reconciled-reply',
    stopReason: 'Released pending follow-up job before reviewer defer: settled-clean.',
  });
  const again = recreateMissingRemediationJob({ ...args, now: '2026-01-01T00:30:00.000Z' });
  assert.equal(again.recreated, false);
  assert.equal(again.reason, 'already-recreated-for-head');
  assert.equal(existsSync(pendingPath), false, 'no second job for the same head');

  // A new head is a new bound.
  const nextHead = recreateMissingRemediationJob({ ...args, headSha: NEXT_HEAD, now: '2026-01-01T00:40:00.000Z' });
  assert.equal(nextHead.recreated, true, JSON.stringify(nextHead));
  assert.equal(readFollowUpJob(pendingPath).revisionRef, NEXT_HEAD);
});

test('remediation-job-missing recovery refuses jobs it does not own', t => {
  const clean = releasedAsSettled(t, APPROVED_CLEAN);
  assert.equal(recreateMissingRemediationJob({ rootDir: clean.rootDir, repo: REPO, prNumber: clean.prNumber,
    headSha: HEAD, strictNonBlockingRemediation: true }).reason, 'review-settled-clean');

  const lenient = releasedAsSettled(t);
  assert.equal(recreateMissingRemediationJob({ rootDir: lenient.rootDir, repo: REPO, prNumber: lenient.prNumber,
    headSha: HEAD, strictNonBlockingRemediation: false }).reason, 'review-settled-clean');

  const operatorStopped = fixture(t, { body: COMMENT_ONLY_WITH_FINDING });
  markFollowUpJobStopped({
    rootDir: operatorStopped.rootDir, jobPath: operatorStopped.created.jobPath, stoppedAt: AT,
    stopCode: 'operator-stop', sourceStatus: 'pending',
    commentDeliveryExemption: 'interrupted-without-reconciled-reply', stopReason: 'Synthetic operator stop.',
  });
  assert.equal(recreateMissingRemediationJob({ rootDir: operatorStopped.rootDir, repo: REPO,
    prNumber: operatorStopped.prNumber, headSha: HEAD }).reason, 'stop-code-operator-stop');

  const empty = mkdtempSync(join(tmpdir(), 'strict-settled-empty-'));
  t.after(() => rmSync(empty, { recursive: true, force: true }));
  assert.equal(recreateMissingRemediationJob({ rootDir: empty, repo: REPO, prNumber: 7, headSha: HEAD }).reason,
    'no-prior-job');
  assert.equal(recreateMissingRemediationJob({ rootDir: empty, repo: REPO, prNumber: 7, headSha: '' }).reason,
    'recovery-input-incomplete');
});
