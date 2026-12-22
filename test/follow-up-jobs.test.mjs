import './helpers/rate-limit-state-isolation.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { followUpJobFilePrefix } from '../src/follow-up-job-names.mjs';
import Database from 'better-sqlite3';
import { ensureReviewStateSchema, openReviewStateDb } from '../src/review-state.mjs';
import { activeRemediationStopDecision } from '../src/follow-up-lifecycle.mjs';
import { summarizePrRoundLedger } from '../src/pr-round-ledger.mjs';

test('LABELSTOPOWNER-01: repeating a terminal stop preserves its own queue record and spent budget', t => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'terminal-same-path-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const job = buildFollowUpJob({ repo: 'fixture/repo', prNumber: 42, reviewerModel: 'codex',
    reviewBody: '## Verdict\nRequest changes\n' });
  job.status = 'stopped';
  job.remediationWorker = { state: 'completed' };
  job.remediationPlan.currentRound = 3;
  job.remediationPlan.maxRounds = 3;
  job.remediationPlan.stop = { code: 'max-rounds-reached' };
  const jobPath = path.join(rootDir, 'data/follow-up-jobs/stopped', `${job.jobId}.json`);
  writeFollowUpJob(jobPath, job);
  const before = readFileSync(jobPath, 'utf8');
  const stopped = requeueFollowUpJobForNextRound({ rootDir, jobPath });
  assert.equal(stopped.alreadyTerminal, true);
  assert.equal(stopped.job.status, 'stopped');
  assert.equal(readFileSync(jobPath, 'utf8'), before);
  assert.equal(summarizePRRemediationLedger(rootDir, job).completedRoundsForPR, 3);
});
import { acquireAmaCloserLease, readAmaCloserLease, rekeyAmaCloserLease, updateAmaCloserLease } from '../src/ama/closer-lease.mjs';
import { readAmaCloserDispatchRecord, updateAmaCloserDispatchRecord } from '../src/ama/dispatch-closer.mjs';
import {
  DEFAULT_MAX_REMEDIATION_ROUNDS,
  FOLLOW_UP_JOB_SCHEMA_VERSION,
  MAX_QUOTA_HOLD_WINDOW_MS,
  ROUND_BUDGET_BY_RISK_CLASS,
  REMEDIATION_REPLY_KIND,
  REMEDIATION_REPLY_SCHEMA_VERSION,
  archiveStoppedFollowUpJobs,
  buildFollowUpJob,
  classifyFollowUpCriticality,
  buildRemediationReply,
  buildStopMetadata,
  computeFollowUpJobStoppedState,
  claimNextFollowUpJob,
  createFollowUpJob,
  extractReviewSummary,
  getFollowUpJobDir,
  markFollowUpJobCompleted,
  markFollowUpJobFailed,
  markFollowUpJobStopped,
  markFollowUpJobSpawned,
  reapTerminalFollowUpWorkspaces,
  readRemediationReplyArtifact,
  requeueInProgressFollowUpJobForRetry,
  salvagePartialRemediationReply,
  readFollowUpJob,
  resolveRoundBudgetForJob,
  requeueFollowUpJobForNextRound,
  stopFollowUpJob,
  summarizePRRemediationLedger,
  validateRemediationReply,
  writeFollowUpJob,
} from '../src/follow-up-jobs.mjs';

test('follow-up job retains the PR head branch for auth recovery', () => {
  const job = buildFollowUpJob({ repo: 'example/repo', prNumber: 42, branch: 'feature/auth-fix', reviewerModel: 'claude', reviewBody: 'Request changes' });
  assert.equal(job.branch, 'feature/auth-fix');
});

function makeJobInput(rootDir) {
  return {
    rootDir,
    repo: 'laceyenterprises/clio',
    prNumber: 7,
    reviewerModel: 'claude',
    linearTicketId: null,
    reviewBody: '## Summary\nCheck auth expiry handling.',
    reviewPostedAt: '2026-04-21T08:00:00.000Z',
    critical: true,
  };
}

const MISSING_REMEDIATION_WORKER = Symbol('missing-remediation-worker');

function makeTempRoot(t, prefix = 'adversarial-review-') {
  const rootDir = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  return rootDir;
}

function writeLedgerTerminalJob(rootDir, {
  fileName,
  remediationWorker = MISSING_REMEDIATION_WORKER,
  currentRound = 1,
  status = 'completed',
} = {}) {
  const dir = getFollowUpJobDir(rootDir, status);
  mkdirSync(dir, { recursive: true });
  const job = {
    schemaVersion: FOLLOW_UP_JOB_SCHEMA_VERSION,
    kind: 'adversarial-review-follow-up',
    status,
    jobId: fileName.replace(/\.json$/, ''),
    createdAt: '2026-05-04T12:00:00.000Z',
    completedAt: '2026-05-04T12:05:00.000Z',
    repo: 'laceyenterprises/agent-os',
    prNumber: 199,
    reviewerModel: 'codex',
    critical: true,
    reviewSummary: 'summary',
    reviewBody: 'body',
    recommendedFollowUpAction: {
      type: 'address-adversarial-review',
      priority: 'high',
      executionModel: 'bounded-manual-rounds',
      maxRounds: 3,
    },
    remediationPlan: {
      mode: 'bounded-manual-rounds',
      maxRounds: 3,
      currentRound,
      rounds: [],
      stop: null,
      nextAction: null,
    },
    remediationReply: {
      kind: REMEDIATION_REPLY_KIND,
      schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
      state: 'awaiting-worker-write',
      path: null,
    },
  };

  if (remediationWorker !== MISSING_REMEDIATION_WORKER) {
    job.remediationWorker = remediationWorker;
  }

  const jobPath = path.join(dir, `${followUpJobFilePrefix(job.repo, job.prNumber)}${fileName}`);
  writeFollowUpJob(jobPath, job);
}

function writePlanMappingFixture(rootDir, {
  planDir = 'projects/example-project',
  planFile = 'PLAN-track-x.json',
  planTicketId = 'T1',
  linearTicketId = 'FIXTURE-207',
  riskClass = 'medium',
  corruptPlan = false,
} = {}) {
  const planDirPath = path.join(rootDir, planDir);
  const planPath = path.join(planDirPath, planFile);
  const mappingPath = `${planPath}.linear-mapping.json`;

  mkdirSync(planDirPath, { recursive: true });
  writeFileSync(mappingPath, `${JSON.stringify({ [planTicketId]: linearTicketId }, null, 2)}\n`, 'utf8');
  writeFileSync(
    planPath,
    corruptPlan
      ? '{not-json}\n'
      : `${JSON.stringify({
          planSchemaVersion: 1,
          tickets: [{ id: planTicketId, riskClass }],
        }, null, 2)}\n`,
    'utf8'
  );
}

test('extractReviewSummary prefers the Summary section when present', () => {
  const reviewBody = [
    '## Summary',
    'Race condition in retry path can double-submit the webhook.',
    '',
    '## Blocking issues',
    '- file: src/worker.mjs',
  ].join('\n');

  assert.equal(
    extractReviewSummary(reviewBody),
    'Race condition in retry path can double-submit the webhook.'
  );
});

test('buildFollowUpJob creates a pending durable handoff record', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 42,
    revisionRef: 'review-head-sha',
    reviewerModel: 'codex',
    linearTicketId: 'FIXTURE-42',
    reviewBody: '## Summary\nTighten null handling.\n\n## Verdict\nRequest changes',
    reviewPostedAt: '2026-04-21T07:46:00.000Z',
    critical: false,
  });

  assert.equal(job.schemaVersion, FOLLOW_UP_JOB_SCHEMA_VERSION);
  assert.equal(job.status, 'pending');
  assert.equal(job.trigger.type, 'github-review-posted');
  assert.equal(job.repo, 'laceyenterprises/clio');
  assert.equal(job.prNumber, 42);
  assert.equal(job.revisionRef, 'review-head-sha');
  assert.equal(job.reviewSummary, 'Tighten null handling.');
  assert.equal(job.verdict_mode, 'enforce');
  assert.equal(job.sessionHandoff.resumePreferred, true);
  assert.equal(job.sessionHandoff.resumeAvailable, false);
  assert.equal(job.remediationPlan.mode, 'bounded-manual-rounds');
  assert.equal(job.remediationPlan.maxRounds, DEFAULT_MAX_REMEDIATION_ROUNDS);
  assert.equal(job.riskClass, null);
  assert.deepEqual(job.remediationPlan.rounds, []);
  assert.equal(job.remediationReply.kind, REMEDIATION_REPLY_KIND);
  assert.equal(job.remediationReply.schemaVersion, REMEDIATION_REPLY_SCHEMA_VERSION);
  assert.equal(job.remediationReply.state, 'awaiting-worker-write');
  assert.equal(job.remediationReply.path, null);
  assert.match(job.jobId, /^laceyenterprises__clio-pr-42-/);
});

test('buildFollowUpJob fails closed when the review body is missing', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 42,
    revisionRef: 'review-head-sha',
    reviewerModel: 'codex',
    reviewBody: undefined,
    reviewPostedAt: '2026-04-21T07:46:00.000Z',
    critical: false,
  });

  assert.equal(job.critical, true);
  assert.equal(job.recommendedFollowUpAction.priority, 'high');
  assert.equal(
    job.recommendedFollowUpAction.summary,
    'Start a follow-up coding session for this PR immediately and address the blocking review findings first.'
  );
});

test('buildFollowUpJob derives clean priority even when a legacy caller says critical', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 43,
    revisionRef: 'review-head-sha',
    reviewerModel: 'codex',
    reviewBody: [
      '## Summary',
      'No remediation remains.',
      '',
      '## Blocking issues',
      '- None.',
      '',
      '## Non-blocking issues',
      '- None.',
      '',
      '## Verdict',
      'Comment only',
    ].join('\n'),
    reviewPostedAt: '2026-04-21T07:46:00.000Z',
    critical: true,
  });

  assert.equal(job.critical, false);
  assert.equal(job.recommendedFollowUpAction.priority, 'normal');
  assert.match(job.recommendedFollowUpAction.summary, /settled cleanly/);
});

test('classifyFollowUpCriticality keeps clean comment-only reviews out of critical follow-up state', () => {
  const result = classifyFollowUpCriticality([
    '## Summary',
    'agent-os#4562 is clean; no blocking findings remain.',
    '',
    '## Blocking issues',
    '- None.',
    '',
    '## Non-blocking issues',
    '- None.',
    '',
    '## Verdict',
    'Comment only',
  ].join('\n'));

  assert.equal(result.critical, false);
  assert.equal(result.blockingFindingState, 'known');
  assert.equal(result.blockingFindingCount, 0);
  assert.equal(result.verdict, 'comment-only');
  assert.equal(result.criticalityReason, null);
});

test('classifyFollowUpCriticality canonicalizes mis-headed clean reviews once', () => {
  const result = classifyFollowUpCriticality([
    '### Summary',
    'Clean follow-up from a reviewer family that emits h3 sections.',
    '',
    '### Blocking issues',
    '- None.',
    '',
    '### Non-blocking issues',
    '- None.',
    '',
    '### Verdict',
    'Comment only',
  ].join('\n'));

  assert.equal(result.critical, false);
  assert.equal(result.blockingFindingState, 'known');
  assert.equal(result.blockingFindingCount, 0);
  assert.equal(result.verdict, 'comment-only');
});

test('classifyFollowUpCriticality keeps blocking reviews on the strict high-priority path', () => {
  const result = classifyFollowUpCriticality([
    '## Summary',
    'Request changes required.',
    '',
    '## Blocking issues',
    '- **Regression in request handling**',
    '  - **File:** src/demo.mjs',
    '  - **Lines:** 10-20',
    '  - **Problem:** Requests can bypass validation.',
    '',
    '## Verdict',
    'Request changes',
  ].join('\n'));

  assert.equal(result.critical, true);
  assert.equal(result.blockingFindingState, 'known');
  assert.equal(result.blockingFindingCount, 1);
  assert.equal(result.verdict, 'request-changes');
  assert.equal(result.criticalityReason, 'request-changes-verdict');
});

test('classifyFollowUpCriticality treats a contradictory request-changes verdict as critical', () => {
  const result = classifyFollowUpCriticality([
    '## Summary',
    'The structured section is contradictory with the effective verdict.',
    '',
    '## Blocking issues',
    '- None.',
    '',
    '## Verdict',
    'Request changes',
  ].join('\n'));

  assert.equal(result.critical, true);
  assert.equal(result.blockingFindingState, 'unknown');
  assert.equal(result.blockingFindingCount, 0);
  assert.equal(result.statedVerdict, 'request-changes');
  assert.equal(result.verdict, 'request-changes');
  assert.equal(result.criticalityReason, 'request-changes-verdict');
});

test('classifyFollowUpCriticality fails closed when both blocking section and verdict are absent', () => {
  const result = classifyFollowUpCriticality([
    'Reviewer output was truncated.',
    'A security concern may remain, but no structured sections survived.',
  ].join('\n'));

  assert.equal(result.critical, true);
  assert.equal(result.blockingFindingState, 'unknown');
  assert.equal(result.blockingFindingCount, 0);
  assert.equal(result.verdict, null);
  assert.equal(result.criticalityReason, 'blocking-section-unparseable');
});

test('classifyFollowUpCriticality fails closed for a clean verdict without blocking section', () => {
  const result = classifyFollowUpCriticality([
    '## Summary',
    'The review output was truncated before its structured finding sections.',
    '',
    '## Verdict',
    'Approved',
  ].join('\n'));

  assert.equal(result.critical, true);
  assert.equal(result.blockingFindingState, 'unknown');
  assert.equal(result.blockingFindingCount, 0);
  assert.equal(result.criticalityReason, 'blocking-section-unparseable');
});

test('buildFollowUpJob rejects advisory-only verdict mode', () => {
  assert.throws(
    () => buildFollowUpJob({
      repo: 'laceyenterprises/clio',
      prNumber: 42,
      revisionRef: 'review-head-sha',
      reviewerModel: 'codex',
      reviewBody: '## Summary\nInformational finding.\n\n## Verdict\nRequest changes',
      reviewPostedAt: '2026-04-21T07:46:00.000Z',
      verdictMode: 'advisory-only',
      critical: false,
    }),
    /advisory-only reviews must not create follow-up remediation jobs/,
  );
});

test('createFollowUpJob writes the pending job JSON under data/follow-up-jobs/pending', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  writePlanMappingFixture(rootDir, { linearTicketId: 'FIXTURE-207', riskClass: 'high' });
  const { job, jobPath } = createFollowUpJob({ branch: 'fixture/remediation',
    ...makeJobInput(rootDir),
    baseBranch: 'release/2026.05',
    linearTicketId: 'FIXTURE-207',
  });

  assert.match(jobPath, /data\/follow-up-jobs\/pending\/.+\.json$/);

  const persisted = JSON.parse(readFileSync(jobPath, 'utf8'));
  assert.deepEqual(persisted, job);
  assert.equal(persisted.baseBranch, 'release/2026.05');
  assert.equal(persisted.recommendedFollowUpAction.priority, 'high');
  assert.equal(persisted.riskClass, 'high');
  // High risk = 3 rounds (more iterations before halting for operator).
  assert.equal(persisted.remediationPlan.maxRounds, 2);
  assert.equal(statSync(jobPath).mode & 0o777, 0o644);
});

test('createFollowUpJob persists settled-clean follow-up text for comment-only reviews with zero blocking findings', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const { job } = createFollowUpJob({ branch: 'fixture/remediation',
    ...makeJobInput(rootDir),
    reviewBody: [
      '## Summary',
      'agent-os#4562 is settled cleanly; the prior critical security concern is not reproducible on the current head.',
      '',
      '## Blocking issues',
      '- None.',
      '',
      '## Non-blocking issues',
      '- None.',
      '',
      '## Verdict',
      'Comment only',
    ].join('\n'),
    critical: false,
  });

  assert.equal(job.recommendedFollowUpAction.priority, 'normal');
  assert.match(job.recommendedFollowUpAction.summary, /settled cleanly; no remediation coding session is required/i);
  assert.doesNotMatch(job.recommendedFollowUpAction.summary, /blocking review findings|adversarial review findings/i);
});

test('advisory-only review skips the remediation queue', (t) => {
  const rootDir = makeTempRoot(t);
  const db = openReviewStateDb(rootDir);
  try {
    ensureReviewStateSchema(db);
    const { repo, prNumber, reviewPostedAt } = makeJobInput(rootDir);
    db.prepare(`INSERT INTO reviewed_prs (repo, pr_number, reviewed_at, reviewer, pr_state, domain_id)
      VALUES (?, ?, ?, 'claude', 'open', 'code-pr')`).run(repo, prNumber, reviewPostedAt);
  } finally {
    db.close();
  }
  mkdirSync(path.join(rootDir, 'domains'));
  writeFileSync(path.join(rootDir, 'domains', 'code-pr.json'),
    JSON.stringify({ mergeAuthority: { strictNonBlockingRemediation: false } }));
  const commentOnly = createFollowUpJob({ skipSettledAdvisories: true, branch: 'fixture/remediation',
    ...makeJobInput(rootDir),
    reviewBody: '## Blocking issues\n- None.\n## Non-blocking issues\n- Fix documentation.\n## Verdict\nComment only',
    critical: false,
  });
  assert.deepEqual(commentOnly, { settledClean: true });
  assert.equal(existsSync(getFollowUpJobDir(rootDir, 'pending')), false);
  const { repo, prNumber } = makeJobInput(rootDir);
  assert.equal(summarizePrRoundLedger(rootDir, { repo, prNumber }).reviewPasses, 1);
  const contradictory = buildFollowUpJob({
    ...makeJobInput(rootDir),
    reviewBody: '## Blocking issues\n- None.\n## Non-blocking issues\n- Fix documentation.\n## Verdict\nRequest changes',
    critical: false,
  });
  assert.equal(contradictory.finalRound, undefined);
  const blocking = buildFollowUpJob({
    ...makeJobInput(rootDir),
    reviewBody: '## Blocking issues\n- Fix auth.\n## Non-blocking issues\n- None.\n## Verdict\nRequest changes',
    critical: true,
  });
  assert.equal(blocking.nonBlockingOnly, false);
  assert.equal(blocking.finalRound, undefined);
});

test('completed comment-only final round is durable PR-wide evidence', (t) => {
  const rootDir = makeTempRoot(t);
  const head = 'a'.repeat(40);
  const job = buildFollowUpJob({
    ...makeJobInput(rootDir),
    revisionRef: head,
    reviewBody: '## Blocking issues\n- None.\n## Non-blocking issues\n- Fix docs.\n## Verdict\nComment only',
    critical: false,
  });
  const completedDir = getFollowUpJobDir(rootDir, 'completed');
  mkdirSync(completedDir, { recursive: true });
  writeFollowUpJob(path.join(completedDir, `${job.jobId}.json`), {
    ...job,
    finalRound: 'comment-only',
    status: 'completed',
    completedAt: '2026-04-21T10:30:00.000Z',
    remediationWorker: { state: 'completed' },
    completion: { workerPushedHeadSha: 'b'.repeat(40) },
    reReview: { requested: false, suppressed: 'comment-only-final-round' },
    remediationPlan: { ...job.remediationPlan, currentRound: 1 },
  });
  const ledger = summarizePRRemediationLedger(rootDir, job);
  assert.deepEqual(ledger.commentOnlyFinalRoundRevisionRefs, [head]);
  assert.deepEqual(ledger.commentOnlyFinalRoundPushedHeads, [{ reviewedHead: head, workerPushedHeadSha: 'b'.repeat(40), completedAt: '2026-04-21T10:30:00.000Z', status: 'completed', pushProof: null }]);
  assert.equal(ledger.completedRoundsForPR, 1);
});

test('a stopped comment-only final round keeps its pushed head in the PR ledger (COMMENTCLOSE-01)', (t) => {
  const rootDir = makeTempRoot(t);
  const head = 'a'.repeat(40);
  const job = buildFollowUpJob({
    ...makeJobInput(rootDir),
    revisionRef: head,
    reviewBody: '## Blocking issues\n- None.\n## Non-blocking issues\n- Fix docs.\n## Verdict\nComment only',
    critical: false,
  });
  const stoppedDir = getFollowUpJobDir(rootDir, 'stopped');
  mkdirSync(stoppedDir, { recursive: true });
  const stoppedJob = {
    ...job,
    finalRound: 'comment-only',
    status: 'stopped',
    stoppedAt: '2026-04-21T10:31:00.000Z',
    remediationWorker: { state: 'completed' },
    completion: { workerPushedHeadSha: 'b'.repeat(40) },
    reReview: { requested: false, suppressed: 'comment-only-final-round' },
    remediationPlan: { ...job.remediationPlan, currentRound: 1, stop: { code: 'max-rounds-reached' } },
  };
  writeFollowUpJob(path.join(stoppedDir, `${job.jobId}.json`), stoppedJob);
  // A pre-spawn stop never ran the worker and carries no suppression marker.
  writeFollowUpJob(path.join(stoppedDir, `${job.jobId}-dup.json`), {
    ...stoppedJob, jobId: `${job.jobId}-dup`, reReview: null, completion: null,
  });
  const ledger = summarizePRRemediationLedger(rootDir, job);
  assert.deepEqual(ledger.commentOnlyFinalRoundRevisionRefs, [head]);
  assert.deepEqual(ledger.commentOnlyFinalRoundPushedHeads, [{
    reviewedHead: head, workerPushedHeadSha: 'b'.repeat(40), completedAt: '2026-04-21T10:31:00.000Z', status: 'stopped',
    pushProof: null,
  }]);
});

test('archiveStoppedFollowUpJobs moves only stopped entries at least 24h old into month archive', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const stoppedDir = getFollowUpJobDir(rootDir, 'stopped');
  mkdirSync(stoppedDir, { recursive: true });
  const nowMs = Date.parse('2026-05-10T12:00:00.000Z');

  function writeStoppedJob(id, ageHours) {
    const jobPath = path.join(stoppedDir, `${id}.json`);
    writeFollowUpJob(jobPath, {
      ...buildFollowUpJob({
        repo: 'laceyenterprises/agent-os',
        prNumber: 480,
        reviewerModel: 'codex',
        reviewBody: '## Summary\nStopped job',
        reviewPostedAt: '2026-05-09T08:00:00.000Z',
        critical: false,
      }),
      jobId: id,
      status: 'stopped',
      stoppedAt: new Date(nowMs - (ageHours * 60 * 60 * 1000)).toISOString(),
    });
    const mtime = new Date(nowMs - (ageHours * 60 * 60 * 1000));
    utimesSync(jobPath, mtime, mtime);
    return jobPath;
  }

  const fresh = writeStoppedJob('stopped-12h', 12);
  const boundary = writeStoppedJob('stopped-24h', 24);
  const old = writeStoppedJob('stopped-48h', 48);
  writeFileSync(`${old}.posted`, 'sidecar\n', 'utf8');
  utimesSync(`${old}.posted`, new Date(nowMs - 48 * 60 * 60 * 1000), new Date(nowMs - 48 * 60 * 60 * 1000));

  const result = archiveStoppedFollowUpJobs({ rootDir, nowMs });

  assert.equal(result.scanned, 3);
  assert.equal(result.archived, 2);
  assert.equal(result.collisions, 0);
  assert.equal(existsSync(fresh), true);
  assert.equal(existsSync(boundary), false);
  assert.equal(existsSync(old), false);

  const archiveDir = path.join(rootDir, 'data', 'follow-up-jobs', 'stopped-archived', '2026-05');
  assert.deepEqual(
    readdirSync(archiveDir).sort(),
    ['stopped-24h.json', 'stopped-48h.json', 'stopped-48h.json.posted']
  );
});

test('archiveStoppedFollowUpJobs uses stoppedAt age before mtime fallback', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const stoppedDir = getFollowUpJobDir(rootDir, 'stopped');
  mkdirSync(stoppedDir, { recursive: true });
  const nowMs = Date.parse('2026-05-10T12:00:00.000Z');
  const jobPath = path.join(stoppedDir, 'semantically-old.json');
  writeFollowUpJob(jobPath, {
    ...buildFollowUpJob({
      repo: 'laceyenterprises/agent-os',
      prNumber: 480,
      reviewerModel: 'codex',
      reviewBody: '## Summary\nStopped job',
      reviewPostedAt: '2026-05-09T08:00:00.000Z',
      critical: false,
    }),
    jobId: 'semantically-old',
    status: 'stopped',
    stoppedAt: '2026-05-09T11:00:00.000Z',
  });
  const freshMtime = new Date(nowMs - (2 * 60 * 60 * 1000));
  utimesSync(jobPath, freshMtime, freshMtime);

  const result = archiveStoppedFollowUpJobs({ rootDir, nowMs });

  assert.equal(result.archived, 1);
  assert.equal(existsSync(jobPath), false);
  assert.equal(existsSync(path.join(
    rootDir,
    'data',
    'follow-up-jobs',
    'stopped-archived',
    '2026-05',
    'semantically-old.json'
  )), true);
});

test('archiveStoppedFollowUpJobs keeps retry-suffixed job sidecars separate', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const stoppedDir = getFollowUpJobDir(rootDir, 'stopped');
  mkdirSync(stoppedDir, { recursive: true });
  const nowMs = Date.parse('2026-05-10T12:00:00.000Z');

  function writeStoppedJob(id) {
    const jobPath = path.join(stoppedDir, `${id}.json`);
    writeFollowUpJob(jobPath, {
      ...buildFollowUpJob({
        repo: 'laceyenterprises/agent-os',
        prNumber: 480,
        reviewerModel: 'codex',
        reviewBody: '## Summary\nStopped job',
        reviewPostedAt: '2026-05-09T08:00:00.000Z',
        critical: false,
      }),
      jobId: id,
      status: 'stopped',
      stoppedAt: '2026-05-09T12:00:00.000Z',
    });
    writeFileSync(`${jobPath}.posted`, `${id} sidecar\n`, 'utf8');
    const mtime = new Date(nowMs - (48 * 60 * 60 * 1000));
    utimesSync(jobPath, mtime, mtime);
    utimesSync(`${jobPath}.posted`, mtime, mtime);
  }

  const base = 'laceyenterprises__adversarial-review-pr-480-2026-05-09T19-00-00-000Z';
  writeStoppedJob(base);
  writeStoppedJob(`${base}-2`);

  const result = archiveStoppedFollowUpJobs({ rootDir, nowMs });

  assert.equal(result.scanned, 2);
  assert.equal(result.archived, 2);
  assert.equal(result.skipped, 0);

  const archiveDir = path.join(rootDir, 'data', 'follow-up-jobs', 'stopped-archived', '2026-05');
  assert.deepEqual(
    readdirSync(archiveDir).sort(),
    [
      `${base}-2.json`,
      `${base}-2.json.posted`,
      `${base}.json`,
      `${base}.json.posted`,
    ]
  );
});

test('archiveStoppedFollowUpJobs keeps stopped entries when archive target differs', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const stoppedDir = getFollowUpJobDir(rootDir, 'stopped');
  mkdirSync(stoppedDir, { recursive: true });
  const nowMs = Date.parse('2026-05-10T12:00:00.000Z');
  const id = 'stopped-duplicate-target';
  const sourcePath = path.join(stoppedDir, `${id}.json`);
  writeFollowUpJob(sourcePath, {
    ...buildFollowUpJob({
      repo: 'laceyenterprises/agent-os',
      prNumber: 480,
      reviewerModel: 'codex',
      reviewBody: '## Summary\nStopped job',
      reviewPostedAt: '2026-05-09T08:00:00.000Z',
      critical: false,
    }),
    jobId: id,
    status: 'stopped',
    stoppedAt: '2026-05-09T12:00:00.000Z',
  });
  writeFileSync(`${sourcePath}.posted`, 'sidecar\n', 'utf8');
  const mtime = new Date(nowMs - (48 * 60 * 60 * 1000));
  utimesSync(sourcePath, mtime, mtime);
  utimesSync(`${sourcePath}.posted`, mtime, mtime);

  const archiveDir = path.join(rootDir, 'data', 'follow-up-jobs', 'stopped-archived', '2026-05');
  mkdirSync(archiveDir, { recursive: true });
  writeFileSync(path.join(archiveDir, `${id}.json`), 'existing archive\n', 'utf8');

  const result = archiveStoppedFollowUpJobs({ rootDir, nowMs });

  assert.equal(result.archived, 0);
  assert.equal(result.skipped, 0);
  assert.equal(result.collisions, 1);
  assert.equal(result.anomalyPaths.length, 1);
  assert.equal(existsSync(sourcePath), true);
  assert.equal(existsSync(`${sourcePath}.posted`), true);
  assert.equal(existsSync(path.join(archiveDir, `${id}.json`)), true);
  assert.equal(existsSync(path.join(archiveDir, `${id}.json.posted`)), false);

  const anomaly = JSON.parse(readFileSync(result.anomalyPaths[0], 'utf8'));
  assert.equal(anomaly.type, 'stopped-archive-collision');
  assert.equal(anomaly.action, 'left-source-in-stopped');
});

test('archiveStoppedFollowUpJobs deduplicates identical archive collisions only', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const stoppedDir = getFollowUpJobDir(rootDir, 'stopped');
  mkdirSync(stoppedDir, { recursive: true });
  const nowMs = Date.parse('2026-05-10T12:00:00.000Z');
  const id = 'stopped-identical-target';
  const sourcePath = path.join(stoppedDir, `${id}.json`);
  writeFollowUpJob(sourcePath, {
    ...buildFollowUpJob({
      repo: 'laceyenterprises/agent-os',
      prNumber: 480,
      reviewerModel: 'codex',
      reviewBody: '## Summary\nStopped job',
      reviewPostedAt: '2026-05-09T08:00:00.000Z',
      critical: false,
    }),
    jobId: id,
    status: 'stopped',
    stoppedAt: '2026-05-09T12:00:00.000Z',
  });
  writeFileSync(`${sourcePath}.posted`, 'sidecar\n', 'utf8');
  const mtime = new Date(nowMs - (48 * 60 * 60 * 1000));
  utimesSync(sourcePath, mtime, mtime);
  utimesSync(`${sourcePath}.posted`, mtime, mtime);

  const archiveDir = path.join(rootDir, 'data', 'follow-up-jobs', 'stopped-archived', '2026-05');
  mkdirSync(archiveDir, { recursive: true });
  writeFileSync(path.join(archiveDir, `${id}.json`), readFileSync(sourcePath, 'utf8'), 'utf8');

  const result = archiveStoppedFollowUpJobs({ rootDir, nowMs });

  assert.equal(result.archived, 0);
  assert.equal(result.collisions, 1);
  assert.equal(result.anomalyPaths.length, 1);
  assert.equal(existsSync(sourcePath), false);
  assert.equal(existsSync(`${sourcePath}.posted`), false);
  assert.equal(existsSync(path.join(archiveDir, `${id}.json`)), true);
  assert.equal(existsSync(path.join(archiveDir, `${id}.json.posted`)), true);

  const anomaly = JSON.parse(readFileSync(result.anomalyPaths[0], 'utf8'));
  assert.equal(anomaly.type, 'stopped-archive-duplicate');
  assert.equal(anomaly.related[0].action, 'removed-identical-source');
});

test('reapTerminalFollowUpWorkspaces removes eligible completed, failed, and archived stopped workspaces', (t) => {
  const rootDir = makeTempRoot(t);
  const completedDir = getFollowUpJobDir(rootDir, 'completed');
  const failedDir = getFollowUpJobDir(rootDir, 'failed');
  const archiveDir = path.join(getFollowUpJobDir(rootDir, 'stoppedArchived'), '2026-05');
  const workspaceRootDir = path.join(rootDir, 'hq', 'adversarial-review', 'follow-up-workspaces');
  mkdirSync(completedDir, { recursive: true });
  mkdirSync(failedDir, { recursive: true });
  mkdirSync(archiveDir, { recursive: true });
  mkdirSync(workspaceRootDir, { recursive: true });
  const nowMs = Date.parse('2026-06-03T12:00:00.000Z');
  const completedJobId = 'laceyenterprises__agent-os-pr-1306-2026-06-01T11-00-00-000Z';
  const failedJobId = 'laceyenterprises__agent-os-pr-1307-2026-06-01T10-00-00-000Z';
  const archivedStoppedJobId = 'laceyenterprises__agent-os-pr-1308-2026-05-31T10-00-00-000Z';
  const freshJobId = 'laceyenterprises__agent-os-pr-1309-2026-06-03T01-00-00-000Z';

  function writeTerminalJob(dir, jobId, status, terminalAt, prNumber) {
    const jobPath = path.join(dir, `${jobId}.json`);
    writeFollowUpJob(jobPath, {
      ...buildFollowUpJob({
        repo: 'laceyenterprises/agent-os',
        prNumber,
        reviewerModel: 'codex',
        reviewBody: '## Summary\nCompleted job',
        reviewPostedAt: '2026-06-01T10:00:00.000Z',
        critical: false,
      }),
      jobId,
      status,
      ...(status === 'completed' ? { completedAt: terminalAt } : {}),
      ...(status === 'failed' ? { failedAt: terminalAt } : {}),
      ...(status === 'stopped' ? { stoppedAt: terminalAt } : {}),
    });
  }

  function writeWorkspace(jobId) {
    const workspaceDir = path.join(workspaceRootDir, jobId);
    mkdirSync(path.join(workspaceDir, '.adversarial-follow-up'), { recursive: true });
    writeFileSync(path.join(workspaceDir, '.adversarial-follow-up', 'codex-last-message.md'), 'done\n', 'utf8');
    return workspaceDir;
  }

  writeTerminalJob(completedDir, completedJobId, 'completed', '2026-06-02T11:00:00.000Z', 1306);
  writeTerminalJob(failedDir, failedJobId, 'failed', '2026-06-02T10:00:00.000Z', 1307);
  writeTerminalJob(archiveDir, archivedStoppedJobId, 'stopped', '2026-06-02T09:00:00.000Z', 1308);
  writeTerminalJob(completedDir, freshJobId, 'completed', '2026-06-03T11:00:00.000Z', 1309);
  const completedWorkspaceDir = writeWorkspace(completedJobId);
  const failedWorkspaceDir = writeWorkspace(failedJobId);
  const archivedWorkspaceDir = writeWorkspace(archivedStoppedJobId);
  const freshWorkspaceDir = writeWorkspace(freshJobId);
  const launchedTrashDirs = [];

  const result = reapTerminalFollowUpWorkspaces({
    rootDir,
    workspaceRootDir,
    nowMs,
    ttlMs: 24 * 60 * 60 * 1000,
    launchTrashDeleterImpl: ({ trashDir }) => launchedTrashDirs.push(trashDir),
  });

  assert.equal(result.scanned, 4);
  assert.equal(result.reaped, 3);
  assert.equal(result.recentTerminalJob, 1);
  assert.equal(existsSync(completedWorkspaceDir), false);
  assert.equal(existsSync(failedWorkspaceDir), false);
  assert.equal(existsSync(archivedWorkspaceDir), false);
  assert.equal(existsSync(freshWorkspaceDir), true);
  assert.equal(launchedTrashDirs.length, 1);
  assert.equal(path.dirname(launchedTrashDirs[0]), realpathSync(path.dirname(workspaceRootDir)));
  assert.equal(readdirSync(launchedTrashDirs[0]).length, 3);
  const trashedCompleted = readdirSync(launchedTrashDirs[0]).find((name) => name.startsWith(completedJobId));
  assert.equal(
    readFileSync(path.join(launchedTrashDirs[0], trashedCompleted, '.adversarial-follow-up', 'codex-last-message.md'), 'utf8'),
    'done\n',
    'the tick left recursive deletion to the background deleter',
  );
  assert.deepEqual(
    result.reapedPaths.slice().sort(),
    [completedWorkspaceDir, failedWorkspaceDir, archivedWorkspaceDir].sort()
  );
});

test('reapTerminalFollowUpWorkspaces restarts deletion of pending trash without newly eligible workspaces', (t) => {
  const rootDir = makeTempRoot(t);
  const workspaceRootDir = path.join(rootDir, 'workspaces');
  const trashDir = `${workspaceRootDir}.trash`;
  mkdirSync(workspaceRootDir);
  mkdirSync(path.join(trashDir, 'leftover'), { recursive: true });
  const launched = [];
  const result = reapTerminalFollowUpWorkspaces({
    rootDir, workspaceRootDir,
    launchTrashDeleterImpl: ({ trashDir: target }) => launched.push(target),
  });
  assert.equal(result.reaped, 0);
  assert.deepEqual(launched.map((target) => realpathSync(target)), [realpathSync(trashDir)]);
});

test('legacy in-root trash is skipped as a workspace and handed to the deleter', (t) => {
  const rootDir = makeTempRoot(t);
  const workspaceRootDir = path.join(rootDir, 'workspaces');
  const legacyTrashDir = path.join(workspaceRootDir, '.reap-trash');
  mkdirSync(path.join(legacyTrashDir, 'batch-old'), { recursive: true });
  const launched = [];
  const result = reapTerminalFollowUpWorkspaces({
    rootDir, workspaceRootDir,
    launchTrashDeleterImpl: ({ trashDir }) => launched.push(trashDir),
  });
  assert.equal(result.scanned, 0);
  assert.equal(result.missingTerminalJob, 0);
  assert.deepEqual(launched, [legacyTrashDir]);
});

test('reapTerminalFollowUpWorkspaces logs unreadable job records, skips missing timestamps, and prefers the latest duplicate terminal record', (t) => {
  const rootDir = makeTempRoot(t);
  const completedDir = getFollowUpJobDir(rootDir, 'completed');
  const failedDir = getFollowUpJobDir(rootDir, 'failed');
  const workspaceRootDir = path.join(rootDir, 'hq', 'adversarial-review', 'follow-up-workspaces');
  mkdirSync(completedDir, { recursive: true });
  mkdirSync(failedDir, { recursive: true });
  mkdirSync(workspaceRootDir, { recursive: true });
  const nowMs = Date.parse('2026-06-03T12:00:00.000Z');
  const duplicateJobId = 'laceyenterprises__agent-os-pr-1310-2026-06-01T11-00-00-000Z';
  const missingTimestampJobId = 'laceyenterprises__agent-os-pr-1311-2026-06-01T12-00-00-000Z';
  const missingTerminalJobId = 'laceyenterprises__agent-os-pr-1312-2026-06-01T13-00-00-000Z';
  const unreadableJobId = 'laceyenterprises__agent-os-pr-1313-2026-06-01T14-00-00-000Z';

  function writeTerminalJob(dir, jobId, status, terminalAt, prNumber) {
    const jobPath = path.join(dir, `${jobId}.json`);
    writeFollowUpJob(jobPath, {
      ...buildFollowUpJob({
        repo: 'laceyenterprises/agent-os',
        prNumber,
        reviewerModel: 'codex',
        reviewBody: '## Summary\nTerminal job',
        reviewPostedAt: '2026-06-01T10:00:00.000Z',
        critical: false,
      }),
      jobId,
      status,
      ...(status === 'completed' && terminalAt ? { completedAt: terminalAt } : {}),
      ...(status === 'failed' && terminalAt ? { failedAt: terminalAt } : {}),
      ...(status === 'stopped' && terminalAt ? { stoppedAt: terminalAt } : {}),
    });
  }

  function writeWorkspace(jobId) {
    const workspaceDir = path.join(workspaceRootDir, jobId);
    mkdirSync(path.join(workspaceDir, '.adversarial-follow-up'), { recursive: true });
    writeFileSync(path.join(workspaceDir, '.adversarial-follow-up', 'codex-last-message.md'), 'done\n', 'utf8');
    return workspaceDir;
  }

  writeTerminalJob(completedDir, duplicateJobId, 'completed', '2026-06-03T11:30:00.000Z', 1310);
  writeTerminalJob(failedDir, duplicateJobId, 'failed', '2026-06-02T08:00:00.000Z', 1310);
  writeTerminalJob(completedDir, missingTimestampJobId, 'completed', null, 1311);
  writeFileSync(path.join(completedDir, `${unreadableJobId}.json`), '{"jobId":', 'utf8');
  const duplicateWorkspaceDir = writeWorkspace(duplicateJobId);
  const missingTimestampWorkspaceDir = writeWorkspace(missingTimestampJobId);
  const missingTerminalWorkspaceDir = writeWorkspace(missingTerminalJobId);
  const unreadableWorkspaceDir = writeWorkspace(unreadableJobId);

  const errors = [];
  const originalError = console.error;
  console.error = (...args) => {
    errors.push(args.map((entry) => String(entry)).join(' '));
  };

  let result;
  try {
    result = reapTerminalFollowUpWorkspaces({
      rootDir,
      workspaceRootDir,
      nowMs,
      ttlMs: 24 * 60 * 60 * 1000,
    });
  } finally {
    console.error = originalError;
  }

  assert.equal(result.scanned, 4);
  assert.equal(result.reaped, 0);
  assert.equal(result.recentTerminalJob, 1);
  assert.equal(result.missingTerminalTimestamp, 1);
  assert.equal(result.missingTerminalJob, 2);
  assert.equal(result.unreadableJobRecords, 1);
  assert.deepEqual(result.missingTerminalTimestampPaths, [missingTimestampWorkspaceDir]);
  assert.equal(existsSync(duplicateWorkspaceDir), true);
  assert.equal(existsSync(missingTimestampWorkspaceDir), true);
  assert.equal(existsSync(missingTerminalWorkspaceDir), true);
  assert.equal(existsSync(unreadableWorkspaceDir), true);
  assert.equal(errors.length, 2);
  assert.match(errors.join('\n'), /Skipping unreadable terminal workspace job record/);
  assert.match(errors.join('\n'), /has no parseable completedAt\/failedAt\/stoppedAt timestamp/);
  assert.match(errors.join('\n'), new RegExp(missingTimestampWorkspaceDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('reapTerminalFollowUpWorkspaces lets a parseable duplicate timestamp beat an empty one', (t) => {
  const rootDir = makeTempRoot(t);
  const completedDir = getFollowUpJobDir(rootDir, 'completed');
  const failedDir = getFollowUpJobDir(rootDir, 'failed');
  const workspaceRootDir = path.join(rootDir, 'hq', 'adversarial-review', 'follow-up-workspaces');
  mkdirSync(completedDir, { recursive: true });
  mkdirSync(failedDir, { recursive: true });
  mkdirSync(workspaceRootDir, { recursive: true });
  const nowMs = Date.parse('2026-06-03T12:00:00.000Z');
  const jobId = 'laceyenterprises__agent-os-pr-1316-2026-06-01T11-00-00-000Z';

  function writeTerminalJob(dir, status, terminalAt) {
    const jobPath = path.join(dir, `${jobId}.json`);
    writeFollowUpJob(jobPath, {
      ...buildFollowUpJob({
        repo: 'laceyenterprises/agent-os',
        prNumber: 1316,
        reviewerModel: 'codex',
        reviewBody: '## Summary\nTerminal job',
        reviewPostedAt: '2026-06-01T10:00:00.000Z',
        critical: false,
      }),
      jobId,
      status,
      ...(status === 'completed' && terminalAt ? { completedAt: terminalAt } : {}),
      ...(status === 'failed' && terminalAt ? { failedAt: terminalAt } : {}),
    });
  }

  writeTerminalJob(completedDir, 'completed', null);
  writeTerminalJob(failedDir, 'failed', '2026-06-02T08:00:00.000Z');
  const workspaceDir = path.join(workspaceRootDir, jobId);
  mkdirSync(path.join(workspaceDir, '.adversarial-follow-up'), { recursive: true });

  const errors = [];
  const result = reapTerminalFollowUpWorkspaces({
    rootDir,
    workspaceRootDir,
    nowMs,
    ttlMs: 24 * 60 * 60 * 1000,
    launchTrashDeleterImpl: () => {},
    logErrorImpl: (...args) => {
      errors.push(args.map((entry) => String(entry)).join(' '));
    },
  });

  assert.equal(result.scanned, 1);
  assert.equal(result.reaped, 1);
  assert.equal(result.missingTerminalTimestamp, 0);
  assert.deepEqual(errors, []);
  assert.equal(existsSync(workspaceDir), false);
});

test('reapTerminalFollowUpWorkspaces uses the newest terminal timestamp on a job record', (t) => {
  const rootDir = makeTempRoot(t);
  const failedDir = getFollowUpJobDir(rootDir, 'failed');
  const workspaceRootDir = path.join(rootDir, 'hq', 'adversarial-review', 'follow-up-workspaces');
  mkdirSync(failedDir, { recursive: true });
  mkdirSync(workspaceRootDir, { recursive: true });
  const nowMs = Date.parse('2026-06-03T12:00:00.000Z');
  const jobId = 'laceyenterprises__agent-os-pr-1317-2026-06-01T12-00-00-000Z';
  const jobPath = path.join(failedDir, `${jobId}.json`);
  writeFollowUpJob(jobPath, {
    ...buildFollowUpJob({
      repo: 'laceyenterprises/agent-os',
      prNumber: 1317,
      reviewerModel: 'codex',
      reviewBody: '## Summary\nFailed job',
      reviewPostedAt: '2026-06-01T10:00:00.000Z',
      critical: false,
    }),
    jobId,
    status: 'failed',
    completedAt: '2026-06-02T08:00:00.000Z',
    failedAt: '2026-06-03T11:45:00.000Z',
  });
  const workspaceDir = path.join(workspaceRootDir, jobId);
  mkdirSync(path.join(workspaceDir, '.adversarial-follow-up'), { recursive: true });

  const result = reapTerminalFollowUpWorkspaces({
    rootDir,
    workspaceRootDir,
    nowMs,
    ttlMs: 24 * 60 * 60 * 1000,
  });

  assert.equal(result.scanned, 1);
  assert.equal(result.reaped, 0);
  assert.equal(result.recentTerminalJob, 1);
  assert.equal(existsSync(workspaceDir), true);
});

test('reapTerminalFollowUpWorkspaces falls back to archived jobs when an active terminal record is unreadable', (t) => {
  const rootDir = makeTempRoot(t);
  const stoppedDir = getFollowUpJobDir(rootDir, 'stopped');
  const archiveDir = path.join(
    getFollowUpJobDir(rootDir, 'stoppedArchived'),
    '2026-05',
  );
  const workspaceRootDir = path.join(rootDir, 'hq', 'adversarial-review', 'follow-up-workspaces');
  mkdirSync(stoppedDir, { recursive: true });
  mkdirSync(archiveDir, { recursive: true });
  mkdirSync(workspaceRootDir, { recursive: true });
  const nowMs = Date.parse('2026-06-03T12:00:00.000Z');
  const jobId = 'laceyenterprises__agent-os-pr-1318-2026-06-01T12-00-00-000Z';
  writeFileSync(path.join(stoppedDir, `${jobId}.json`), '{"jobId":', 'utf8');
  writeFollowUpJob(path.join(archiveDir, `${jobId}.json`), {
    ...buildFollowUpJob({
      repo: 'laceyenterprises/agent-os',
      prNumber: 1318,
      reviewerModel: 'codex',
      reviewBody: '## Summary\nStopped job',
      reviewPostedAt: '2026-06-01T10:00:00.000Z',
      critical: false,
    }),
    jobId,
    status: 'stopped',
    stoppedAt: '2026-06-02T08:00:00.000Z',
  });
  const workspaceDir = path.join(workspaceRootDir, jobId);
  mkdirSync(path.join(workspaceDir, '.adversarial-follow-up'), { recursive: true });
  const errors = [];

  const result = reapTerminalFollowUpWorkspaces({
    rootDir,
    workspaceRootDir,
    nowMs,
    ttlMs: 24 * 60 * 60 * 1000,
    launchTrashDeleterImpl: () => {},
    logErrorImpl: (...args) => {
      errors.push(args.map((entry) => String(entry)).join(' '));
    },
  });

  assert.equal(result.scanned, 1);
  assert.equal(result.reaped, 1);
  assert.equal(result.unreadableJobRecords, 1);
  assert.equal(result.missingTerminalJob, 0);
  assert.equal(existsSync(workspaceDir), false);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /Skipping unreadable terminal workspace job record/);
});

test('reapTerminalFollowUpWorkspaces continues after a per-workspace delete failure', (t) => {
  const rootDir = makeTempRoot(t);
  const completedDir = getFollowUpJobDir(rootDir, 'completed');
  const workspaceRootDir = path.join(rootDir, 'hq', 'adversarial-review', 'follow-up-workspaces');
  mkdirSync(completedDir, { recursive: true });
  mkdirSync(workspaceRootDir, { recursive: true });
  const nowMs = Date.parse('2026-06-03T12:00:00.000Z');
  const blockedJobId = 'laceyenterprises__agent-os-pr-1314-2026-06-01T11-00-00-000Z';
  const reapedJobId = 'laceyenterprises__agent-os-pr-1315-2026-06-01T11-05-00-000Z';

  function writeCompletedJob(jobId, prNumber) {
    const jobPath = path.join(completedDir, `${jobId}.json`);
    writeFollowUpJob(jobPath, {
      ...buildFollowUpJob({
        repo: 'laceyenterprises/agent-os',
        prNumber,
        reviewerModel: 'codex',
        reviewBody: '## Summary\nCompleted job',
        reviewPostedAt: '2026-06-01T10:00:00.000Z',
        critical: false,
      }),
      jobId,
      status: 'completed',
      completedAt: '2026-06-02T10:00:00.000Z',
    });
  }

  function writeWorkspace(jobId) {
    const workspaceDir = path.join(workspaceRootDir, jobId);
    mkdirSync(path.join(workspaceDir, '.adversarial-follow-up'), { recursive: true });
    writeFileSync(path.join(workspaceDir, '.adversarial-follow-up', 'codex-last-message.md'), 'done\n', 'utf8');
    return workspaceDir;
  }

  writeCompletedJob(blockedJobId, 1314);
  writeCompletedJob(reapedJobId, 1315);
  const blockedWorkspaceDir = writeWorkspace(blockedJobId);
  const reapedWorkspaceDir = writeWorkspace(reapedJobId);
  const errors = [];

  const result = reapTerminalFollowUpWorkspaces({
    rootDir,
    workspaceRootDir,
    nowMs,
    ttlMs: 24 * 60 * 60 * 1000,
    launchTrashDeleterImpl: () => {},
    renameSyncImpl: (targetPath, destination) => {
      if (targetPath === blockedWorkspaceDir) {
        const err = new Error('resource busy');
        err.code = 'EBUSY';
        throw err;
      }
      renameSync(targetPath, destination);
    },
    logErrorImpl: (...args) => {
      errors.push(args.map((entry) => String(entry)).join(' '));
    },
  });

  assert.equal(result.scanned, 2);
  assert.equal(result.reaped, 1);
  assert.equal(result.errors, 1);
  assert.equal(existsSync(blockedWorkspaceDir), true);
  assert.equal(existsSync(reapedWorkspaceDir), false);
  assert.deepEqual(result.reapedPaths, [reapedWorkspaceDir]);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /Failed to reap terminal workspace/);
});

test('reapTerminalFollowUpWorkspaces logs permission context when a delete failure hides ownership details', (t) => {
  const rootDir = makeTempRoot(t);
  const completedDir = getFollowUpJobDir(rootDir, 'completed');
  const workspaceRootDir = path.join(rootDir, 'hq', 'adversarial-review', 'follow-up-workspaces');
  mkdirSync(completedDir, { recursive: true });
  mkdirSync(workspaceRootDir, { recursive: true });
  const nowMs = Date.parse('2026-06-03T12:00:00.000Z');
  const jobId = 'laceyenterprises__agent-os-pr-1317-2026-06-01T11-00-00-000Z';
  const jobPath = path.join(completedDir, `${jobId}.json`);
  writeFollowUpJob(jobPath, {
    ...buildFollowUpJob({
      repo: 'laceyenterprises/agent-os',
      prNumber: 1317,
      reviewerModel: 'codex',
      reviewBody: '## Summary\nCompleted job',
      reviewPostedAt: '2026-06-01T10:00:00.000Z',
      critical: false,
    }),
    jobId,
    status: 'completed',
    completedAt: '2026-06-02T10:00:00.000Z',
  });
  const workspaceDir = path.join(workspaceRootDir, jobId);
  mkdirSync(path.join(workspaceDir, '.adversarial-follow-up'), { recursive: true });
  const errors = [];
  const previousEnv = {
    HQ_ROOT: process.env.HQ_ROOT,
    LOGNAME: process.env.LOGNAME,
    USER: process.env.USER,
  };
  process.env.HQ_ROOT = '/tmp/hq-root-for-test';
  process.env.LOGNAME = 'test-runner';
  process.env.USER = 'test-runner';

  let result;
  try {
    result = reapTerminalFollowUpWorkspaces({
      rootDir,
      workspaceRootDir,
      nowMs,
      ttlMs: 24 * 60 * 60 * 1000,
      launchTrashDeleterImpl: () => {},
      renameSyncImpl: (targetPath, destination) => {
        renameSync(targetPath, destination);
        const err = new Error('permission denied');
        err.code = 'EACCES';
        throw err;
      },
      logErrorImpl: (...args) => {
        errors.push(args.map((entry) => String(entry)).join(' '));
      },
    });
  } finally {
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }

  assert.equal(result.scanned, 1);
  assert.equal(result.reaped, 0);
  assert.equal(result.errors, 1);
  assert.equal(existsSync(workspaceDir), false);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /EACCES: permission denied/);
  assert.match(errors[0], /While running as test-runner with HQ_ROOT=\/tmp\/hq-root-for-test/);
  assert.match(errors[0], new RegExp(workspaceDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('reapTerminalFollowUpWorkspaces records a structured anomaly for permission delete failures', (t) => {
  const rootDir = makeTempRoot(t);
  const completedDir = getFollowUpJobDir(rootDir, 'completed');
  const workspaceRootDir = path.join(rootDir, 'hq', 'adversarial-review', 'follow-up-workspaces');
  mkdirSync(completedDir, { recursive: true });
  mkdirSync(workspaceRootDir, { recursive: true });
  const nowMs = Date.parse('2026-06-03T12:10:00.000Z');
  const jobId = 'laceyenterprises__agent-os-pr-1318-2026-06-01T11-00-00-000Z';
  const jobPath = path.join(completedDir, `${jobId}.json`);
  writeFollowUpJob(jobPath, {
    ...buildFollowUpJob({
      repo: 'laceyenterprises/agent-os',
      prNumber: 1318,
      reviewerModel: 'codex',
      reviewBody: '## Summary\nCompleted job',
      reviewPostedAt: '2026-06-01T10:00:00.000Z',
      critical: false,
    }),
    jobId,
    status: 'completed',
    completedAt: '2026-06-02T10:00:00.000Z',
  });
  const workspaceDir = path.join(workspaceRootDir, jobId);
  mkdirSync(path.join(workspaceDir, '.adversarial-follow-up'), { recursive: true });
  const errors = [];

  const result = reapTerminalFollowUpWorkspaces({
    rootDir,
    workspaceRootDir,
    nowMs,
    ttlMs: 24 * 60 * 60 * 1000,
    launchTrashDeleterImpl: () => {},
    renameSyncImpl: () => {
      const err = new Error('permission denied');
      err.code = 'EACCES';
      throw err;
    },
    logErrorImpl: (...args) => {
      errors.push(args.map((entry) => String(entry)).join(' '));
    },
    env: {
      HQ_ROOT: '/tmp/hq-root-for-test',
      LOGNAME: 'daemon-user',
      USER: 'daemon-user',
    },
  });

  assert.equal(result.scanned, 1);
  assert.equal(result.reaped, 0);
  assert.equal(result.errors, 1);
  assert.equal(existsSync(workspaceDir), true);
  assert.equal(result.anomalyPaths.length, 1);
  assert.match(result.anomalyPaths[0], /data\/archive-anomalies\//);
  const anomaly = JSON.parse(readFileSync(result.anomalyPaths[0], 'utf8'));
  assert.equal(anomaly.type, 'terminal-workspace-reap-permission-denied');
  assert.equal(anomaly.name, jobId);
  assert.equal(anomaly.workspacePath, workspaceDir);
  assert.equal(anomaly.hqRoot, '/tmp/hq-root-for-test');
  assert.deepEqual(anomaly.error, {
    code: 'EACCES',
    message: 'permission denied',
  });
  assert.equal(anomaly.runtime.user, 'daemon-user');
  assert.equal(anomaly.action, 'left-workspace-in-place');
  assert.equal(anomaly.workspace.runtimeUidMatchesOwner, true);
  assert.equal(errors.length, 1);
});

test('createFollowUpJob does not overwrite an existing job file when ids collide', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const input = makeJobInput(rootDir);

  const first = createFollowUpJob({ branch: 'fixture/remediation', ...input });
  const second = createFollowUpJob({ branch: 'fixture/remediation', ...input });

  assert.notEqual(first.jobPath, second.jobPath);
  assert.notEqual(first.job.jobId, second.job.jobId);

  const firstPersisted = JSON.parse(readFileSync(first.jobPath, 'utf8'));
  const secondPersisted = JSON.parse(readFileSync(second.jobPath, 'utf8'));
  assert.equal(firstPersisted.jobId, first.job.jobId);
  assert.equal(secondPersisted.jobId, second.job.jobId);
});

test('readFollowUpJob normalizes legacy v1 jobs into bounded remediation shape', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const jobPath = path.join(rootDir, 'legacy.json');
  writeFileSync(jobPath, `${JSON.stringify({
    schemaVersion: 1,
    kind: 'adversarial-review-follow-up',
    status: 'completed',
    jobId: 'legacy-job',
    createdAt: '2026-04-21T08:00:00.000Z',
    repo: 'laceyenterprises/clio',
    prNumber: 7,
    reviewerModel: 'claude',
    critical: true,
    reviewSummary: 'Legacy job',
    reviewBody: 'Legacy body',
    recommendedFollowUpAction: {
      type: 'address-adversarial-review',
      priority: 'high',
      summary: 'Legacy',
    },
    claimedAt: '2026-04-21T10:00:00.000Z',
    claimedBy: {
      workerType: 'codex-remediation',
      launcherPid: 7,
    },
    remediationWorker: {
      model: 'codex',
      state: 'spawned',
      processId: 8123,
    },
    completedAt: '2026-04-21T10:05:00.000Z',
    completion: {
      preview: 'Legacy completion',
    },
  }, null, 2)}\n`, 'utf8');

  const normalized = readFollowUpJob(jobPath);
  assert.equal(normalized.schemaVersion, 2);
  assert.equal(normalized.remediationPlan.mode, 'bounded-manual-rounds');
  assert.equal(normalized.remediationPlan.maxRounds, 6);
  assert.equal(normalized.remediationPlan.currentRound, 1);
  assert.equal(normalized.remediationPlan.rounds[0].state, 'completed');
  assert.equal(normalized.remediationPlan.rounds[0].worker.processId, 8123);
  assert.equal(normalized.remediationPlan.rounds[0].completion.preview, 'Legacy completion');
  assert.equal(normalized.recommendedFollowUpAction.executionModel, 'bounded-manual-rounds');
  assert.equal(normalized.remediationReply.kind, REMEDIATION_REPLY_KIND);
  assert.equal(normalized.remediationReply.state, 'awaiting-worker-write');
  assert.equal(normalized.remediationReply.path, null);
});

test('readFollowUpJob preserves cached simplicity notes and derives missing legacy notes', (t) => {
  const rootDir = makeTempRoot(t);
  const jobPath = path.join(rootDir, 'advisory.json');
  const derived = 'Reuse the shared cache; save 40 lines.';
  const cached = 'Reuse the existing worker; avoid one subprocess.';
  const reviewBody = `## Summary\nSynthetic change.\n\n## Verdict\nComment only\n\n## Simplicity and cost (advisory)\n${derived}`;
  for (const [fields, expected] of [
    [{ simplicityNote: cached }, cached],
    [{ simplicityNote: cached, reviewBody }, cached],
    [{ reviewBody }, derived],
    [{ simplicityNote: null, reviewBody }, derived],
    [{}, null],
  ]) {
    writeFileSync(jobPath, JSON.stringify({ repo: 'example/repo', prNumber: 42, ...fields }));
    assert.equal(readFollowUpJob(jobPath).simplicityNote, expected);
  }
});

test('readFollowUpJob preserves elevated schema v2 remediation budgets', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  try {
    const jobPath = path.join(rootDir, 'elevated-budget.json');
    writeFileSync(jobPath, `${JSON.stringify({
      schemaVersion: FOLLOW_UP_JOB_SCHEMA_VERSION,
      kind: 'adversarial-review-follow-up',
      status: 'pending',
      jobId: 'elevated-budget-job',
      createdAt: '2026-04-21T08:00:00.000Z',
      repo: 'laceyenterprises/clio',
      prNumber: 7,
      reviewerModel: 'claude',
      riskClass: 'critical',
      critical: true,
      reviewSummary: 'Critical job',
      reviewBody: 'Critical body',
      recommendedFollowUpAction: {
        type: 'address-adversarial-review',
        priority: 'high',
        summary: 'Critical',
        maxRounds: 12,
      },
      remediationPlan: {
        mode: 'bounded-manual-rounds',
        maxRounds: 12,
        currentRound: 0,
        rounds: [],
      },
    }, null, 2)}\n`, 'utf8');

    const normalized = readFollowUpJob(jobPath);
    assert.equal(normalized.riskClass, 'critical');
    assert.equal(normalized.remediationPlan.maxRounds, 12);
    assert.equal(normalized.recommendedFollowUpAction.maxRounds, 12);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('readFollowUpJob replaces stale historical critical priority with structured clean truth', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const jobPath = path.join(rootDir, 'legacy-clean.json');
  const cleanJob = buildFollowUpJob({
    repo: 'laceyenterprises/agent-os',
    prNumber: 207,
    reviewerModel: 'codex',
    reviewBody: [
      '## Summary',
      'No remediation remains.',
      '',
      '## Blocking issues',
      '- None.',
      '',
      '## Non-blocking issues',
      '- None.',
      '',
      '## Verdict',
      'Comment only',
    ].join('\n'),
    reviewPostedAt: '2026-04-21T08:00:00.000Z',
    critical: false,
  });
  writeFileSync(jobPath, `${JSON.stringify({
    ...cleanJob,
    critical: true,
    recommendedFollowUpAction: {
      ...cleanJob.recommendedFollowUpAction,
      priority: 'high',
      summary: 'Legacy critical remediation required immediately.',
      operatorHint: 'preserve this non-derived field',
    },
  }, null, 2)}\n`, 'utf8');

  const normalized = readFollowUpJob(jobPath);
  assert.equal(normalized.critical, false);
  assert.equal(normalized.recommendedFollowUpAction.priority, 'normal');
  assert.match(normalized.recommendedFollowUpAction.summary, /settled cleanly/);
  assert.equal(
    normalized.recommendedFollowUpAction.operatorHint,
    'preserve this non-derived field'
  );
});

test('resolveRoundBudgetForJob maps each supported risk class to the expected round budget', () => {
  for (const [riskClass, expectedBudget] of Object.entries(ROUND_BUDGET_BY_RISK_CLASS)) {
    const resolution = resolveRoundBudgetForJob({
      riskClass,
      remediationPlan: { maxRounds: expectedBudget },
    }, { rootDir: '/tmp' });
    assert.equal(resolution.riskClass, riskClass);
    assert.equal(resolution.roundBudget, expectedBudget);
  }
});

test('resolveRoundBudgetForJob preserves bump-elevated persisted budgets above the legacy default', () => {
  // Explicit operator bumps and higher-risk native budgets must not be truncated
  // to the historical uniform default. The #4921 retrigger inflation is handled
  // by making --exact-head-now default to no implicit bump.
  const resolution = resolveRoundBudgetForJob({
    riskClass: 'high',
    remediationPlan: { maxRounds: 12 },
  }, { rootDir: '/tmp', preferPersisted: true });
  assert.equal(resolution.roundBudget, 12);
});

test('resolveRoundBudgetForJob falls back to medium for spec-less jobs', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const resolution = resolveRoundBudgetForJob({
    repo: 'laceyenterprises/clio',
    prNumber: 7,
    linearTicketId: null,
  }, { rootDir, preferPersisted: false });

  assert.equal(resolution.riskClass, 'medium');
  // Convergence loop default (post-2026-08-21): medium = 3 rounds —
  // initial remediation + two auto-retries.
  assert.equal(resolution.roundBudget, 2);
});

test('resolveRoundBudgetForJob resolves risk class from plan mapping sidecars', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  writePlanMappingFixture(rootDir, {
    linearTicketId: 'FIXTURE-501',
    planTicketId: 'PMO-A1',
    riskClass: 'critical',
  });

  const resolution = resolveRoundBudgetForJob({
    repo: 'laceyenterprises/clio',
    prNumber: 7,
    linearTicketId: 'FIXTURE-501',
  }, { rootDir, preferPersisted: false });

  assert.equal(resolution.riskClass, 'critical');
  // critical risk = 4 rounds: maximum bot iterations before halting
  // for operator. Pulling operator attention is most expensive on
  // critical PRs, so we let the bot try harder first.
  assert.equal(resolution.roundBudget, 2);
});

test('resolveRoundBudgetForJob falls back to medium when the linked plan file is corrupt', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  writePlanMappingFixture(rootDir, {
    linearTicketId: 'FIXTURE-999',
    planTicketId: 'BROKEN-1',
    riskClass: 'critical',
    corruptPlan: true,
  });

  const resolution = resolveRoundBudgetForJob({
    repo: 'laceyenterprises/clio',
    prNumber: 7,
    linearTicketId: 'FIXTURE-999',
  }, { rootDir, preferPersisted: false });

  assert.equal(resolution.riskClass, 'medium');
  assert.equal(resolution.roundBudget, 2);
});

test('summarizePRRemediationLedger excludes terminal jobs without a spawned remediation worker', () => {
  const cases = [
    ['null remediationWorker', null, 0],
    ['missing remediationWorker', MISSING_REMEDIATION_WORKER, 0],
    ['never-spawned remediationWorker', { state: 'never-spawned' }, 0],
    ['spawned remediationWorker', { state: 'spawned' }, 2],
    ['completed remediationWorker', { state: 'completed' }, 2],
    ['array remediationWorker', [], 0],
    ['malformed remediationWorker', 'corrupt-worker-shape', 0],
  ];

  for (const [label, remediationWorker, expectedRounds] of cases) {
    const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
    try {
      writeLedgerTerminalJob(rootDir, {
        fileName: `${label.replace(/\s+/g, '-')}.json`,
        remediationWorker,
        currentRound: 2,
      });

      const summary = summarizePRRemediationLedger(rootDir, {
        repo: 'laceyenterprises/agent-os',
        prNumber: 199,
      });

      assert.equal(summary.completedRoundsForPR, expectedRounds, label);
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
    }
  }
});

test('readFollowUpJob whitelists persisted remediationReply fields during normalization', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const jobPath = path.join(rootDir, 'job.json');
  writeFileSync(jobPath, `${JSON.stringify({
    schemaVersion: 2,
    kind: 'adversarial-review-follow-up',
    status: 'pending',
    jobId: 'job-1',
    createdAt: '2026-04-21T08:00:00.000Z',
    repo: 'laceyenterprises/clio',
    prNumber: 7,
    reviewerModel: 'claude',
    critical: false,
    reviewSummary: 'Summary',
    reviewBody: 'Body',
    remediationReply: {
      state: 'worker-wrote-reply',
      path: 'data/follow-up-jobs/workspaces/job-1/.adversarial-follow-up/remediation-reply.json',
      arbitraryKey: 'should-not-survive',
      reReview: {
        requested: true,
      },
    },
  }, null, 2)}\n`, 'utf8');

  const normalized = readFollowUpJob(jobPath);
  assert.deepEqual(normalized.remediationReply, {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    state: 'worker-wrote-reply',
    path: 'data/follow-up-jobs/workspaces/job-1/.adversarial-follow-up/remediation-reply.json',
  });
  assert.equal('arbitraryKey' in normalized.remediationReply, false);
  assert.equal('reReview' in normalized.remediationReply, false);
});

test('readFollowUpJob normalizes persisted remediation stop metadata through trusted stop builder', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const jobPath = path.join(rootDir, 'job.json');
  writeFileSync(jobPath, `${JSON.stringify({
    schemaVersion: 2,
    kind: 'adversarial-review-follow-up',
    status: 'stopped',
    jobId: 'job-1',
    createdAt: '2026-04-21T08:00:00.000Z',
    repo: 'laceyenterprises/clio',
    prNumber: 7,
    reviewerModel: 'claude',
    critical: false,
    reviewSummary: 'Summary',
    reviewBody: 'Body',
    remediationPlan: {
      mode: 'bounded-manual-rounds',
      maxRounds: 2,
      currentRound: 1,
      rounds: [{ round: 1, state: 'stopped' }],
      stopReason: 'Persisted reason',
      stop: {
        code: 17,
        reason: ['bad-type'],
        stoppedAt: '2026-04-21T10:00:00.000Z',
        stoppedBy: { type: 'operator', requestedBy: 'paul' },
        sourceStatus: false,
        currentRound: 999,
        maxRounds: 999,
        arbitraryKey: 'should-not-survive',
      },
    },
  }, null, 2)}\n`, 'utf8');

  const normalized = readFollowUpJob(jobPath);
  assert.deepEqual(normalized.remediationPlan.stop, buildStopMetadata({
    code: 17,
    reason: 'Persisted reason',
    stoppedAt: '2026-04-21T10:00:00.000Z',
    stoppedBy: { type: 'operator', requestedBy: 'paul' },
    sourceStatus: false,
    currentRound: 1,
    maxRounds: 2,
  }));
  assert.equal('arbitraryKey' in normalized.remediationPlan.stop, false);
});

test('claimNextFollowUpJob moves the oldest pending file into in-progress metadata', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation', ...makeJobInput(rootDir) });
  createFollowUpJob({ branch: 'fixture/remediation',
    ...makeJobInput(rootDir),
    prNumber: 8,
    reviewPostedAt: '2026-04-21T09:00:00.000Z',
  });

  const claimed = claimNextFollowUpJob({
    rootDir,
    claimedAt: '2026-04-21T10:00:00.000Z',
    launcherPid: 4242,
  });

  assert.ok(claimed);
  assert.match(claimed.jobPath, /data\/follow-up-jobs\/in-progress\/.+\.json$/);
  assert.equal(claimed.job.status, 'in_progress');
  assert.equal(claimed.job.claimedAt, '2026-04-21T10:00:00.000Z');
  assert.equal(claimed.job.claimedBy.workerType, 'codex-remediation');
  assert.equal(claimed.job.claimedBy.launcherPid, 4242);
  assert.equal(claimed.job.remediationPlan.currentRound, 1);
  assert.equal(claimed.job.remediationPlan.rounds[0].state, 'claimed');
  assert.equal(existsSync(path.join(getFollowUpJobDir(rootDir, 'pending'), `${claimed.job.jobId}.json`)), false);
});

test('rekeyed active closer defers a reviewed-head job after the lease age threshold', (t) => {
  const rootDir = makeTempRoot(t);
  const created = createFollowUpJob({ branch: 'fixture/remediation', ...makeJobInput(rootDir), revisionRef: 'reviewed' });
  const job = readFollowUpJob(created.jobPath);
  writeFollowUpJob(created.jobPath, { ...job, revisionRef: 'reviewed' });
  acquireAmaCloserLease({ rootDir, repo: job.repo, prNumber: job.prNumber,
    headSha: 'rekeyed', now: '2026-04-21T09:00:00.000Z' });
  updateAmaCloserLease({ rootDir, repo: job.repo, prNumber: job.prNumber,
    headSha: 'rekeyed', status: 'dispatched', lrqId: 'lrq_rekeyed',
    now: '2026-04-21T09:00:00.000Z' });
  updateAmaCloserDispatchRecord(rootDir, { repo: job.repo, prNumber: job.prNumber,
    headSha: 'rekeyed' }, () => ({ repo: job.repo, prNumber: job.prNumber,
    headSha: 'rekeyed', state: 'dispatched', lastObservedStatus: 'running',
    lastObservedAt: '2026-04-21T09:31:00.000Z' }));
  assert.equal(claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T09:31:00.000Z',
    closerReconciliationOptions: { readLaunchRequestStatusImpl: () => ({ ok: false }) },
  }), null);
  assert.ok(existsSync(created.jobPath));
});

test('claimNextFollowUpJob records clean review jobs without spawning remediation', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const created = createFollowUpJob({ branch: 'fixture/remediation',
    ...makeJobInput(rootDir),
    critical: false,
    reviewBody: [
      '## Summary',
      'Everything is settled.',
      '',
      '## Blocking issues',
      '- None.',
      '',
      '## Non-blocking issues',
      '- None.',
      '',
      '## Verdict',
      '',
      'Comment only',
    ].join('\n'),
  });

  const claimed = claimNextFollowUpJob({
    rootDir,
    claimedAt: '2026-04-21T10:00:00.000Z',
    launcherPid: 4242,
    returnStopped: true,
  });

  assert.ok(claimed);
  assert.equal(claimed.stopped, true);
  assert.equal(claimed.reason, 'no-remediation-required');
  assert.equal(claimed.job.status, 'stopped');
  assert.equal(claimed.job.remediationPlan.stop.code, 'no-remediation-required');
  assert.equal(claimed.job.remediationPlan.currentRound, 0);
  assert.equal(claimed.job.remediationWorker, null);
  assert.match(claimed.jobPath, /data\/follow-up-jobs\/stopped\/.+\.json$/);
  assert.equal(existsSync(created.jobPath), false);
});

test('claimNextFollowUpJob treats excluded repo/pr keys as case-insensitive', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation',
    ...makeJobInput(rootDir),
    repo: 'LaceyEnterprises/Clio',
    prNumber: 7,
  });
  createFollowUpJob({ branch: 'fixture/remediation',
    ...makeJobInput(rootDir),
    repo: 'laceyenterprises/clio',
    prNumber: 8,
    reviewPostedAt: '2026-04-21T09:00:00.000Z',
  });

  const claimed = claimNextFollowUpJob({
    rootDir,
    claimedAt: '2026-04-21T10:00:00.000Z',
    launcherPid: 4242,
    excludedRepoPrKeys: new Set(['laceyenterprises/clio#7']),
  });

  assert.ok(claimed);
  assert.equal(claimed.job.prNumber, 8);
});

test('claimNextFollowUpJob honors explicit operator requeues for settled reviews', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation',
    ...makeJobInput(rootDir),
    critical: false,
    reviewBody: [
      '## Summary',
      'Everything is settled.',
      '',
      '## Blocking issues',
      '- None.',
      '',
      '## Non-blocking issues',
      '- None.',
      '',
      '## Verdict',
      '',
      'Comment only',
    ].join('\n'),
  });

  const stopped = claimNextFollowUpJob({
    rootDir,
    claimedAt: '2026-04-21T10:00:00.000Z',
    launcherPid: 4242,
    returnStopped: true,
  });
  const requeued = requeueFollowUpJobForNextRound({
    rootDir,
    jobPath: stopped.jobPath,
    requestedAt: '2026-04-21T10:05:00.000Z',
    requestedBy: 'pr-label:fixture-operator',
    reason: 'Operator asked to address non-blocking review flags.',
  });

  const claimed = claimNextFollowUpJob({
    rootDir,
    claimedAt: '2026-04-21T10:06:00.000Z',
    launcherPid: 4243,
    returnStopped: true,
  });

  assert.match(requeued.jobPath, /data\/follow-up-jobs\/pending\/.+\.json$/);
  assert.equal(requeued.job.remediationPlan.nextAction.operatorOverride, true);
  assert.ok(claimed);
  assert.equal(claimed.stopped, undefined);
  assert.equal(claimed.job.status, 'in_progress');
  assert.equal(claimed.job.remediationPlan.currentRound, 1);
  assert.equal(claimed.job.remediationPlan.rounds[0].state, 'claimed');
  assert.equal(claimed.job.remediationPlan.rounds[0].claimedBy.launcherPid, 4243);
});

test('claimNextFollowUpJob logs and retries settled jobs when stopped-marking fails', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const settled = createFollowUpJob({ branch: 'fixture/remediation',
    ...makeJobInput(rootDir),
    critical: false,
    reviewBody: '## Summary\nClean.\n\n## Blocking issues\n- None.\n\n## Non-blocking issues\n- None.\n\n## Verdict\nComment only',
  });
  createFollowUpJob({ branch: 'fixture/remediation',
    ...makeJobInput(rootDir),
    prNumber: 8,
    reviewPostedAt: '2026-04-21T09:00:00.000Z',
  });

  const errors = [];
  const originalError = console.error;
  console.error = (...args) => {
    errors.push(args);
  };

  try {
    const claimed = claimNextFollowUpJob({
      rootDir,
      claimedAt: '2026-04-21T10:00:00.000Z',
      markStoppedImpl: () => {
        throw new Error('broken settled stop move');
      },
    });

    assert.ok(claimed);
    assert.equal(claimed.job.prNumber, 8);
  } finally {
    console.error = originalError;
  }

  assert.equal(existsSync(settled.jobPath), true);
  assert.equal(errors.length, 1);
  assert.match(String(errors[0][0]), /failed to mark no-remediation-required job stopped/);
});

test('claimNextFollowUpJob skips exhausted pending jobs after moving them to stopped', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const exhausted = createFollowUpJob({ branch: 'fixture/remediation',
    ...makeJobInput(rootDir),
    prNumber: 7,
    reviewPostedAt: '2026-04-21T08:00:00.000Z',
    maxRemediationRounds: 1,
  });
  createFollowUpJob({ branch: 'fixture/remediation',
    ...makeJobInput(rootDir),
    prNumber: 8,
    reviewPostedAt: '2026-04-21T09:00:00.000Z',
  });

  writeFollowUpJob(exhausted.jobPath, {
    ...exhausted.job,
    remediationPlan: {
      ...exhausted.job.remediationPlan,
      currentRound: 1,
      rounds: [{ round: 1, state: 'completed' }],
      nextAction: {
        type: 'consume-pending-round',
        round: 2,
        operatorVisibility: 'explicit',
      },
    },
  });

  const claimed = claimNextFollowUpJob({
    rootDir,
    claimedAt: '2026-04-21T10:00:00.000Z',
    launcherPid: 4242,
  });

  assert.ok(claimed);
  assert.equal(claimed.job.prNumber, 8);
  assert.equal(
    existsSync(path.join(getFollowUpJobDir(rootDir, 'stopped'), `${exhausted.job.jobId}.json`)),
    true
  );
});

test('claimNextFollowUpJob continues past an exhausted job when stopped-marking fails', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation',
    ...makeJobInput(rootDir),
    maxRemediationRounds: 1,
  });
  createFollowUpJob({ branch: 'fixture/remediation',
    ...makeJobInput(rootDir),
    prNumber: 8,
    reviewPostedAt: '2026-04-21T09:00:00.000Z',
  });

  const exhaustedPath = path.join(getFollowUpJobDir(rootDir, 'pending'), 'laceyenterprises__clio-pr-7-2026-04-21T08-00-00-000Z.json');
  const exhausted = readFollowUpJob(exhaustedPath);
  writeFollowUpJob(exhaustedPath, {
    ...exhausted,
    remediationPlan: {
      ...exhausted.remediationPlan,
      currentRound: 1,
      rounds: [{ round: 1, state: 'completed' }],
    },
  });

  const errors = [];
  const originalError = console.error;
  console.error = (...args) => {
    errors.push(args);
  };

  let claimed;
  try {
    claimed = claimNextFollowUpJob({
      rootDir,
      claimedAt: '2026-04-21T10:00:00.000Z',
      markStoppedImpl: () => {
        throw new Error('broken stop move');
      },
    });
  } finally {
    console.error = originalError;
  }

  assert.ok(claimed);
  assert.equal(claimed.job.prNumber, 8);
  assert.equal(existsSync(exhaustedPath), true);
  assert.equal(errors.length, 1);
  assert.match(String(errors[0][0]), /failed to mark max-rounds-reached job stopped/);
});

test('markFollowUpJobFailed moves an in-progress job into failed with error context', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation', ...makeJobInput(rootDir) });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });

  const failed = markFollowUpJobFailed({
    rootDir,
    jobPath: claimed.jobPath,
    error: new Error('gh repo clone failed'),
    failedAt: '2026-04-21T10:05:00.000Z',
  });

  assert.match(failed.jobPath, /data\/follow-up-jobs\/failed\/.+\.json$/);
  assert.equal(failed.job.status, 'failed');
  assert.equal(failed.job.failedAt, '2026-04-21T10:05:00.000Z');
  assert.equal(failed.job.failure.code, 'worker-failure');
  assert.equal(failed.job.failure.message, 'gh repo clone failed');
  assert.equal(failed.job.remediationPlan.rounds[0].state, 'failed');
  assert.equal(existsSync(claimed.jobPath), false);
});

test('markFollowUpJobFailed is idempotent when the failed record already exists', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation', ...makeJobInput(rootDir) });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });

  const failed = markFollowUpJobFailed({
    rootDir,
    jobPath: claimed.jobPath,
    error: new Error('first failure'),
    failedAt: '2026-04-21T10:05:00.000Z',
  });

  const repeated = markFollowUpJobFailed({
    rootDir,
    jobPath: claimed.jobPath,
    error: new Error('second failure'),
    failedAt: '2026-04-21T10:06:00.000Z',
  });

  assert.equal(repeated.jobPath, failed.jobPath);
  assert.deepEqual(repeated.job, readFollowUpJob(failed.jobPath));
  assert.equal(repeated.job.failedAt, '2026-04-21T10:05:00.000Z');
  assert.equal(repeated.job.failure.message, 'first failure');
});

test('markFollowUpJobFailed preserves remediationWorker metadata for existing callers', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation', ...makeJobInput(rootDir) });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });
  writeFollowUpJob(claimed.jobPath, {
    ...claimed.job,
    remediationWorker: {
      model: 'codex',
      state: 'spawned',
      processId: 8123,
      outputPath: 'data/follow-up-jobs/workspaces/job/.adversarial-follow-up/codex-last-message.md',
    },
  });

  const failed = markFollowUpJobFailed({
    rootDir,
    jobPath: claimed.jobPath,
    error: new Error('worker crashed'),
    failedAt: '2026-04-21T10:05:00.000Z',
    failure: {
      finalMessagePath: 'data/follow-up-jobs/workspaces/job/.adversarial-follow-up/codex-last-message.md',
    },
  });

  assert.equal(failed.job.remediationWorker.processId, 8123);
  assert.equal(failed.job.failure.finalMessagePath, 'data/follow-up-jobs/workspaces/job/.adversarial-follow-up/codex-last-message.md');
});

test('markFollowUpJobFailed preserves the supplied failureCode even when failure metadata has its own code field', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation', ...makeJobInput(rootDir) });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });

  const failed = markFollowUpJobFailed({
    rootDir,
    jobPath: claimed.jobPath,
    error: new Error('worker reply artifact was invalid'),
    failedAt: '2026-04-21T10:05:00.000Z',
    failureCode: 'invalid-remediation-reply',
    failure: {
      code: 'accidental-override',
      remediationReplyPath: 'data/follow-up-jobs/workspaces/job/.adversarial-follow-up/remediation-reply.json',
    },
  });

  assert.equal(failed.job.failure.code, 'invalid-remediation-reply');
  assert.equal(failed.job.remediationPlan.rounds[0].failure.code, 'invalid-remediation-reply');
});

// R5 review blocking #1: every terminal record must land in failed/
// (or completed/, stopped/) with `commentDelivery` already populated,
// so the retry walker has a recoverable shape if the post step
// crashes before its own pre-stamp. The mark* functions accept an
// owed-delivery shape and embed it atomically with the move.
test('markFollowUpJobFailed embeds commentDelivery atomically with the terminal write', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation', ...makeJobInput(rootDir) });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });

  const owed = {
    posted: false,
    attempting: false,
    attempts: 0,
    body: '### Remediation Worker — failed',
    repo: 'laceyenterprises/clio',
    prNumber: 7,
    workerClass: 'codex',
    owedAt: '2026-04-21T10:05:00.000Z',
  };
  const failed = markFollowUpJobFailed({
    rootDir,
    jobPath: claimed.jobPath,
    error: new Error('artifact missing'),
    failedAt: '2026-04-21T10:05:00.000Z',
    failureCode: 'artifact-missing-completion',
    commentDelivery: owed,
  });

  const onDisk = JSON.parse(readFileSync(failed.jobPath, 'utf8'));
  assert.equal(onDisk.commentDelivery.posted, false);
  assert.equal(onDisk.commentDelivery.body, '### Remediation Worker — failed');
  assert.equal(onDisk.commentDelivery.repo, 'laceyenterprises/clio');
  assert.equal(onDisk.commentDelivery.prNumber, 7);
  assert.equal(onDisk.commentDelivery.workerClass, 'codex');
  assert.equal(onDisk.commentDelivery.owedAt, '2026-04-21T10:05:00.000Z');
});

test('markFollowUpJobCompleted embeds commentDelivery atomically with the terminal write', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation', ...makeJobInput(rootDir) });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });

  const owed = {
    posted: false,
    attempting: false,
    attempts: 0,
    body: '### Remediation Worker — completed',
    repo: 'laceyenterprises/clio',
    prNumber: 7,
    workerClass: 'codex',
    owedAt: '2026-04-21T10:06:00.000Z',
  };
  const completed = markFollowUpJobCompleted({
    rootDir,
    jobPath: claimed.jobPath,
    completedAt: '2026-04-21T10:06:00.000Z',
    commentDelivery: owed,
  });

  const onDisk = JSON.parse(readFileSync(completed.jobPath, 'utf8'));
  assert.equal(onDisk.commentDelivery.body, '### Remediation Worker — completed');
  assert.equal(onDisk.commentDelivery.owedAt, '2026-04-21T10:06:00.000Z');
});

test('markFollowUpJobSpawned records the expected remediation reply artifact path', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation', ...makeJobInput(rootDir) });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });

  const spawned = markFollowUpJobSpawned({
    jobPath: claimed.jobPath,
    spawnedAt: '2026-04-21T10:01:00.000Z',
    worker: {
      processId: 8123,
      workspaceDir: 'data/follow-up-jobs/workspaces/example',
      replyPath: 'data/follow-up-jobs/workspaces/example/.adversarial-follow-up/remediation-reply.json',
    },
  });

  assert.equal(spawned.job.remediationReply.kind, REMEDIATION_REPLY_KIND);
  assert.equal(spawned.job.remediationReply.state, 'awaiting-worker-write');
  assert.equal(
    spawned.job.remediationReply.path,
    'data/follow-up-jobs/workspaces/example/.adversarial-follow-up/remediation-reply.json'
  );
});

test('buildRemediationReply and validateRemediationReply accept a re-review request contract', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 42,
    reviewerModel: 'codex',
    linearTicketId: 'FIXTURE-42',
    reviewBody: '## Summary\nTighten null handling.',
    reviewPostedAt: '2026-04-21T07:46:00.000Z',
    critical: false,
  });

  const reply = buildRemediationReply({
    job,
    outcome: 'completed',
    summary: 'Patched null handling and added a regression test.',
    validation: ['npm test'],
    blockers: [],
    reReviewRequested: true,
    reReviewReason: 'The remediation is landed and ready for another adversarial pass.',
  });

  assert.equal(reply.kind, REMEDIATION_REPLY_KIND);
  assert.equal(reply.schemaVersion, REMEDIATION_REPLY_SCHEMA_VERSION);
  assert.equal(reply.reReview.requested, true);
  assert.equal(reply.reReview.reason, 'The remediation is landed and ready for another adversarial pass.');
  assert.deepEqual(validateRemediationReply(reply, { expectedJob: job }), reply);
});

test('validateRemediationReply rejects non-string validation entries', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 42,
    reviewerModel: 'codex',
    linearTicketId: 'FIXTURE-42',
    reviewBody: '## Summary\nTighten null handling.',
    reviewPostedAt: '2026-04-21T07:46:00.000Z',
    critical: false,
  });

  assert.throws(
    () => validateRemediationReply({
      kind: REMEDIATION_REPLY_KIND,
      schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
      jobId: job.jobId,
      repo: job.repo,
      prNumber: job.prNumber,
      outcome: 'completed',
      summary: 'Patched null handling.',
      validation: ['npm test', { command: 'npm run lint' }],
      blockers: [],
      reReview: {
        requested: false,
        reason: null,
      },
    }, { expectedJob: job }),
    /validation\[1\] must be a non-empty string/
  );
});

test('validateRemediationReply accepts legacy string-array blockers under schemaVersion 1 (backward compat)', () => {
  // The blockers field carries two shapes under `schemaVersion: 1`:
  // - structured objects { finding, reasoning?, needsHumanInput? } —
  //   the new per-finding accountability form.
  // - legacy non-empty strings — predates the structured form and is
  //   what previously-persisted reply artifacts on disk hold. The
  //   reconciler re-reads those artifacts during retry / comment
  //   recovery, so rejecting the legacy shape outright would render
  //   valid persisted data invalid mid-deploy. Keeping schemaVersion 1
  //   backward-compatible (the reviewer's recommended fix) avoids a
  //   schema bump + branched validation + migration tests.
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 42,
    reviewerModel: 'codex',
    reviewBody: '## Summary\nTighten null handling.',
    reviewPostedAt: '2026-04-21T07:46:00.000Z',
    critical: false,
  });

  const legacyReply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'blocked',
    summary: 'Blocked on missing credential.',
    validation: [],
    blockers: ['waiting on token'],
    reReview: { requested: false, reason: null },
    // No addressed[]/pushback[] — legacy reply, coverage check skipped.
  };

  assert.deepEqual(validateRemediationReply(legacyReply, { expectedJob: job }), legacyReply);
});

test('validateRemediationReply rejects blank string entries in legacy blockers form', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 43,
    reviewerModel: 'codex',
    reviewBody: '## Summary\nTighten null handling.',
    reviewPostedAt: '2026-04-21T07:47:00.000Z',
    critical: false,
  });

  assert.throws(
    () => validateRemediationReply({
      kind: REMEDIATION_REPLY_KIND,
      schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
      jobId: job.jobId,
      repo: job.repo,
      prNumber: job.prNumber,
      outcome: 'blocked',
      summary: 'Blocked on something.',
      validation: [],
      blockers: ['   '],
      reReview: { requested: false, reason: null },
    }, { expectedJob: job }),
    /blockers\[0\] must be a non-empty string/
  );
});

test('validateRemediationReply accepts structured blockers with finding+reasoning', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 60,
    reviewerModel: 'codex',
    reviewBody: '## Summary\nThree findings.',
    reviewPostedAt: '2026-05-02T14:00:00.000Z',
    critical: false,
  });

  const reply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'blocked',
    summary: 'Hard exit on finding 3.',
    validation: ['npm test'],
    blockers: [
      {
        finding: 'Reviewer wants a destructive schema migration on a 50M-row table.',
        reasoning: 'Migration requires DBA approval; not within worker authority.',
        needsHumanInput: 'DBA approval + maintenance window',
      },
    ],
    reReview: { requested: false, reason: null },
  };

  assert.deepEqual(validateRemediationReply(reply, { expectedJob: job }), reply);
});

test('validateRemediationReply accepts operational blockers outside per-finding coverage', () => {
  const reviewBody = [
    '## Summary',
    'Two blockers.',
    '',
    '## Blocking Issues',
    '- Title: First finding',
    '  File: src/a.mjs',
    '  Lines: 1-5',
    '  Problem: First problem.',
    '- Title: Second finding',
    '  File: src/b.mjs',
    '  Lines: 10-20',
    '  Problem: Second problem.',
  ].join('\n');
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 62,
    reviewerModel: 'codex',
    reviewBody,
    reviewPostedAt: '2026-05-02T15:01:00.000Z',
    critical: false,
  });

  const reply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'partial',
    summary: 'Fixed the review findings but stopped on branch state.',
    validation: ['npm test'],
    addressed: [
      { title: 'First finding', finding: 'First problem.', action: 'Fixed.' },
      { title: 'Second finding', finding: 'Second problem.', action: 'Fixed.' },
    ],
    pushback: [],
    blockers: [],
    operationalBlockers: [
      {
        title: 'branch-contamination',
        finding: 'Patch-equivalent commits are present on the branch.',
        reasoning: 'The orchestrator must replay the patch on a clean head.',
      },
    ],
    reReview: { requested: false, reason: null },
  };

  assert.deepEqual(validateRemediationReply(reply, { expectedJob: job }), reply);
});

test('validateRemediationReply repairs known operational blockers misplaced in blockers[]', () => {
  const reviewBody = [
    '## Summary',
    'Two blockers.',
    '',
    '## Blocking Issues',
    '- Title: First finding',
    '  File: src/a.mjs',
    '  Lines: 1-5',
    '  Problem: First problem.',
    '- Title: Second finding',
    '  File: src/b.mjs',
    '  Lines: 10-20',
    '  Problem: Second problem.',
  ].join('\n');
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 63,
    reviewerModel: 'codex',
    reviewBody,
    reviewPostedAt: '2026-05-02T15:02:00.000Z',
    critical: false,
  });

  const reply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'partial',
    summary: 'Fixed the review findings but stopped on branch state.',
    validation: ['npm test'],
    addressed: [
      { title: 'First finding', finding: 'First problem.', action: 'Fixed.' },
      { title: 'Second finding', finding: 'Second problem.', action: 'Fixed.' },
    ],
    pushback: [],
    blockers: [
      {
        title: 'branch-contamination',
        finding: 'Patch-equivalent commits are present on the branch.',
        reasoning: 'The orchestrator must replay the patch on a clean head.',
      },
    ],
    reReview: { requested: false, reason: null },
  };

  const validated = validateRemediationReply(reply, { expectedJob: job });
  assert.deepEqual(validated.blockers, []);
  assert.equal(validated.operationalBlockers.length, 1);
  assert.equal(validated.operationalBlockers[0].title, 'branch-contamination');
});

test('validateRemediationReply does not mask malformed blocker containers while normalizing operational blockers', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 6301,
    reviewerModel: 'codex',
    reviewBody: '## Summary\nx',
    reviewPostedAt: '2026-05-02T15:02:30.000Z',
    critical: false,
  });

  assert.throws(
    () => validateRemediationReply({
      kind: REMEDIATION_REPLY_KIND,
      schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
      jobId: job.jobId,
      repo: job.repo,
      prNumber: job.prNumber,
      outcome: 'partial',
      summary: 'Malformed blocker container should still fail.',
      validation: ['npm test'],
      blockers: 'branch-contamination',
      operationalBlockers: [
        { title: 'stale-pr-head', finding: 'Remote PR head moved.', reasoning: 'Replay is required.' },
      ],
      reReview: { requested: false, reason: null },
    }, { expectedJob: job }),
    /blockers must be an array/
  );

  assert.throws(
    () => validateRemediationReply({
      kind: REMEDIATION_REPLY_KIND,
      schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
      jobId: job.jobId,
      repo: job.repo,
      prNumber: job.prNumber,
      outcome: 'partial',
      summary: 'Malformed operationalBlockers container should still fail.',
      validation: ['npm test'],
      blockers: [
        { title: 'branch-contamination', finding: 'Branch contains replayed commits.', reasoning: 'Replay is required.' },
      ],
      operationalBlockers: 'stale-pr-head',
      reReview: { requested: false, reason: null },
    }, { expectedJob: job }),
    /operationalBlockers must be an array/
  );
});

test('validateRemediationReply rejects malformed blockers[] entries', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 61,
    reviewerModel: 'codex',
    reviewBody: '## Summary\nx',
    reviewPostedAt: '2026-05-02T15:00:00.000Z',
    critical: false,
  });

  const baseReply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'blocked',
    summary: 'Stopped on a hard exit.',
    validation: [],
    addressed: [],
    pushback: [],
    reReview: { requested: false, reason: null },
  };

  // Missing finding.
  assert.throws(
    () => validateRemediationReply(
      { ...baseReply, blockers: [{ reasoning: 'no finding here' }] },
      { expectedJob: job }
    ),
    /blockers\[0\]\.finding must be a non-empty string/
  );

  // Has finding but neither reasoning nor needsHumanInput.
  assert.throws(
    () => validateRemediationReply(
      { ...baseReply, blockers: [{ finding: 'X' }] },
      { expectedJob: job }
    ),
    /blockers\[0\] must include a non-empty reasoning or needsHumanInput field/
  );

  // Array (not an object, not a string) rejected.
  assert.throws(
    () => validateRemediationReply(
      { ...baseReply, blockers: [['nested', 'array']] },
      { expectedJob: job }
    ),
    /blockers\[0\] must be a non-empty string or an object/
  );
});

test('validateRemediationReply rejects a re-review request without a durable reason', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 42,
    reviewerModel: 'codex',
    linearTicketId: 'FIXTURE-42',
    reviewBody: '## Summary\nTighten null handling.',
    reviewPostedAt: '2026-04-21T07:46:00.000Z',
    critical: false,
  });

  assert.throws(
    () => validateRemediationReply({
      kind: REMEDIATION_REPLY_KIND,
      schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
      jobId: job.jobId,
      repo: job.repo,
      prNumber: job.prNumber,
      outcome: 'completed',
      summary: 'Patched null handling.',
      validation: [],
      blockers: [],
      reReview: {
        requested: true,
        reason: '',
      },
    }, { expectedJob: job }),
    /reReview\.reason is required/
  );
});

test('buildRemediationReply carries addressed[] and pushback[] entries through to the durable reply', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 51,
    reviewerModel: 'codex',
    linearTicketId: 'FIXTURE-51',
    reviewBody: '## Summary\nThree blocking issues.',
    reviewPostedAt: '2026-05-02T10:00:00.000Z',
    critical: false,
  });

  const reply = buildRemediationReply({
    job,
    outcome: 'completed',
    summary: 'Two findings fixed; pushed back on the third.',
    validation: ['npm test'],
    addressed: [
      {
        title: 'Retry double-submit race',
        finding: 'Race in retry path can double-submit.',
        action: 'Added an idempotency token + dedupe check.',
        files: ['src/worker.mjs'],
      },
      {
        finding: 'Missing null check on auth header.',
        action: 'Added explicit guard + regression test.',
      },
    ],
    pushback: [
      {
        finding: 'Reviewer asked to refactor the entire dispatch module.',
        reasoning: 'Out of scope for this PR; tracked as separate ticket FIXTURE-99.',
      },
    ],
    blockers: [],
    reReviewRequested: true,
    reReviewReason: 'Two of three addressed, one pushback recorded — ready for re-review.',
  });

  assert.equal(reply.addressed.length, 2);
  assert.equal(reply.addressed[0].title, 'Retry double-submit race');
  assert.equal(reply.addressed[0].finding, 'Race in retry path can double-submit.');
  assert.deepEqual(reply.addressed[0].files, ['src/worker.mjs']);
  assert.equal(reply.pushback.length, 1);
  assert.equal(reply.pushback[0].reasoning, 'Out of scope for this PR; tracked as separate ticket FIXTURE-99.');
  assert.deepEqual(validateRemediationReply(reply, { expectedJob: job }), reply);
});

test('validateRemediationReply validates optional per-finding titles', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 82,
    reviewerModel: 'codex',
    reviewBody: '## Summary\nx',
    reviewPostedAt: '2026-05-02T17:02:00.000Z',
    critical: false,
  });
  const baseReply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'completed',
    summary: 'Fixed it.',
    validation: ['npm test'],
    addressed: [{ title: 'Good title', finding: 'Issue.', action: 'Fixed.' }],
    pushback: [],
    blockers: [],
    reReview: { requested: true, reason: 'ready' },
  };

  assert.deepEqual(validateRemediationReply(baseReply, { expectedJob: job }), baseReply);
  assert.throws(
    () => validateRemediationReply(
      { ...baseReply, addressed: [{ title: '', finding: 'Issue.', action: 'Fixed.' }] },
      { expectedJob: job },
    ),
    /addressed\[0\]\.title must be a non-empty string/,
  );
});

test('validateRemediationReply requires matching titles for Title-led blocking findings', () => {
  const reviewBody = [
    '## Summary',
    'Two titled blockers.',
    '',
    '## Blocking Issues',
    '- Title: Retry path can double-submit',
    '  File: src/a.mjs',
    '  Problem: First problem.',
    '- Title: Missing auth guard',
    '  File: src/b.mjs',
    '  Problem: Second problem.',
  ].join('\n');
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 83,
    reviewerModel: 'codex',
    reviewBody,
    reviewPostedAt: '2026-05-02T17:03:00.000Z',
    critical: false,
  });
  const baseReply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'completed',
    summary: 'Fixed it.',
    validation: ['npm test'],
    addressed: [
      { title: 'Retry path can double-submit', finding: 'First problem.', action: 'Fixed.' },
      { title: 'Missing auth guard', finding: 'Second problem.', action: 'Fixed.' },
    ],
    pushback: [],
    blockers: [],
    reReview: { requested: true, reason: 'ready' },
  };

  assert.deepEqual(validateRemediationReply(baseReply, { expectedJob: job }), baseReply);
  assert.throws(
    () => validateRemediationReply(
      {
        ...baseReply,
        addressed: [
          { finding: 'First problem.', action: 'Fixed.' },
          { title: 'Missing auth guard', finding: 'Second problem.', action: 'Fixed.' },
        ],
      },
      { expectedJob: job },
    ),
    /addressed\[0\]\.title is required/,
  );
  assert.throws(
    () => validateRemediationReply(
      {
        ...baseReply,
        addressed: [
          { title: 'Retry double-submit', finding: 'First problem.', action: 'Fixed.' },
          { title: 'Missing auth guard', finding: 'Second problem.', action: 'Fixed.' },
        ],
      },
      { expectedJob: job },
    ),
    /titles must match.*Missing: Retry path can double-submit.*Unexpected: Retry double-submit/,
  );

  const normalizedTitleReply = {
    ...baseReply,
    addressed: [
      { title: 'RETRY PATH CAN DOUBLE\u2011SUBMIT', finding: 'First problem.', action: 'Fixed.' },
      { title: 'missing auth guard', finding: 'Second problem.', action: 'Fixed.' },
    ],
  };
  assert.deepEqual(validateRemediationReply(normalizedTitleReply, { expectedJob: job }), normalizedTitleReply);
});

test('validateRemediationReply enforces title coverage for mixed-title blocking findings', () => {
  const reviewBody = [
    '## Summary',
    'One titled blocker and one legacy untitled blocker.',
    '',
    '## Blocking Issues',
    '- Title: Retry path can double-submit',
    '  File: src/a.mjs',
    '  Problem: First problem.',
    '- File: src/b.mjs',
    '  Problem: Second problem.',
  ].join('\n');
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 84,
    reviewerModel: 'codex',
    reviewBody,
    reviewPostedAt: '2026-05-02T17:04:00.000Z',
    critical: false,
  });
  const baseReply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'completed',
    summary: 'Fixed it.',
    validation: ['npm test'],
    addressed: [
      { title: 'Retry path can double-submit', finding: 'First problem.', action: 'Fixed.' },
      { finding: 'Second problem.', action: 'Fixed.' },
    ],
    pushback: [],
    blockers: [],
    reReview: { requested: true, reason: 'ready' },
  };

  assert.deepEqual(validateRemediationReply(baseReply, { expectedJob: job }), baseReply);
  assert.throws(
    () => validateRemediationReply(
      {
        ...baseReply,
        addressed: [
          { finding: 'First problem.', action: 'Fixed.' },
          { finding: 'Second problem.', action: 'Fixed.' },
        ],
      },
      { expectedJob: job },
    ),
    /titles must match.*Missing: Retry path can double-submit/,
  );
  assert.throws(
    () => validateRemediationReply(
      {
        ...baseReply,
        addressed: [
          { title: 'Retry typo title', finding: 'First problem.', action: 'Fixed.' },
          { finding: 'Second problem.', action: 'Fixed.' },
        ],
      },
      { expectedJob: job },
    ),
    /titles must match.*Missing: Retry path can double-submit.*Unexpected: Retry typo title/,
  );
});

test('validateRemediationReply explains string blockers when titled reviews require structured titles', () => {
  const reviewBody = [
    '## Summary',
    'One titled blocker.',
    '',
    '## Blocking Issues',
    '- Title: Destructive migration',
    '  File: src/a.mjs',
    '  Problem: Needs DBA input.',
  ].join('\n');
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 85,
    reviewerModel: 'codex',
    reviewBody,
    reviewPostedAt: '2026-05-02T17:05:00.000Z',
    critical: false,
  });
  const reply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'blocked',
    summary: 'Blocked on DBA input.',
    validation: ['npm test'],
    addressed: [],
    pushback: [],
    blockers: ['DBA input required.'],
    reReview: { requested: false, reason: null },
  };

  assert.throws(
    () => validateRemediationReply(reply, { expectedJob: job }),
    /blockers\[0\] is a string.*must be objects with a non-empty title/,
  );
});

test('validateRemediationReply rejects noisy public per-finding fields', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 84,
    reviewerModel: 'codex',
    reviewBody: '## Summary\nx',
    reviewPostedAt: '2026-05-02T17:04:00.000Z',
    critical: false,
  });
  const baseReply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'completed',
    summary: 'Fixed it.',
    validation: ['npm test'],
    addressed: [{ title: 'Good title', finding: 'Issue.', action: 'Fixed.' }],
    pushback: [],
    blockers: [],
    reReview: { requested: true, reason: 'ready' },
  };

  assert.throws(
    () => validateRemediationReply(
      {
        ...baseReply,
        addressed: [
          {
            title: 'Good title',
            finding: '{"stdout":"raw dump","stderr":"more noise"}',
            action: 'Fixed.',
          },
        ],
      },
      { expectedJob: job },
    ),
    /addressed\[0\]\.finding looks like raw logs, JSON, diff, or tool output/,
  );
  assert.throws(
    () => validateRemediationReply(
      {
        ...baseReply,
        pushback: [
          {
            title: 'Pushback title',
            finding: 'Issue.',
            reasoning: '```text\nraw log\n```',
          },
        ],
        addressed: [],
      },
      { expectedJob: job },
    ),
    /pushback\[0\]\.reasoning looks like raw logs, JSON, diff, or tool output/,
  );

  const inlineBacktickReply = {
    ...baseReply,
    addressed: [
      {
        title: 'Good title',
        finding: 'The docs mentioned the literal ```js marker inline.',
        action: 'Removed the inline ``` marker from the explanation.',
      },
    ],
  };
  assert.deepEqual(validateRemediationReply(inlineBacktickReply, { expectedJob: job }), inlineBacktickReply);
});

test('validateRemediationReply tolerates a reply that omits addressed/pushback entirely (legacy compat)', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 52,
    reviewerModel: 'codex',
    reviewBody: '## Summary\nOne tiny fix.',
    reviewPostedAt: '2026-05-02T11:00:00.000Z',
    critical: false,
  });

  const legacyReply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'completed',
    summary: 'Fixed.',
    validation: ['npm test'],
    blockers: [],
    reReview: { requested: true, reason: 'ready for confirmation' },
    // No addressed[], no pushback[].
  };

  assert.deepEqual(validateRemediationReply(legacyReply, { expectedJob: job }), legacyReply);
});

test('validateRemediationReply rejects malformed addressed[] entries', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 53,
    reviewerModel: 'codex',
    reviewBody: '## Summary\nx',
    reviewPostedAt: '2026-05-02T12:00:00.000Z',
    critical: false,
  });

  const baseReply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'completed',
    summary: 'Fix.',
    validation: ['npm test'],
    blockers: [],
    pushback: [],
    reReview: { requested: true, reason: 'go' },
  };

  // Missing action.
  assert.throws(
    () => validateRemediationReply(
      { ...baseReply, addressed: [{ finding: 'X', action: '' }] },
      { expectedJob: job }
    ),
    /addressed\[0\]\.action must be a non-empty string/
  );

  // Missing finding.
  assert.throws(
    () => validateRemediationReply(
      { ...baseReply, addressed: [{ finding: '', action: 'did the thing' }] },
      { expectedJob: job }
    ),
    /addressed\[0\]\.finding must be a non-empty string/
  );

  // files present but not an array.
  assert.throws(
    () => validateRemediationReply(
      { ...baseReply, addressed: [{ finding: 'X', action: 'Y', files: 'a.js' }] },
      { expectedJob: job }
    ),
    /addressed\[0\]\.files must be an array if provided/
  );

  // files contains a blank string.
  assert.throws(
    () => validateRemediationReply(
      { ...baseReply, addressed: [{ finding: 'X', action: 'Y', files: ['a.js', '   '] }] },
      { expectedJob: job }
    ),
    /addressed\[0\]\.files\[1\] must be a non-empty string/
  );

  // Entry is a string (workers sometimes try to send the legacy
  // string-array shape).
  assert.throws(
    () => validateRemediationReply(
      { ...baseReply, addressed: ['Just a string'] },
      { expectedJob: job }
    ),
    /addressed\[0\] must be an object/
  );
});

test('validateRemediationReply rejects malformed pushback[] entries', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 54,
    reviewerModel: 'codex',
    reviewBody: '## Summary\nx',
    reviewPostedAt: '2026-05-02T13:00:00.000Z',
    critical: false,
  });

  const baseReply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'completed',
    summary: 'Fix.',
    validation: ['npm test'],
    addressed: [],
    blockers: [],
    reReview: { requested: true, reason: 'go' },
  };

  // Missing reasoning.
  assert.throws(
    () => validateRemediationReply(
      { ...baseReply, pushback: [{ finding: 'X', reasoning: '' }] },
      { expectedJob: job }
    ),
    /pushback\[0\]\.reasoning must be a non-empty string/
  );

  // Missing finding.
  assert.throws(
    () => validateRemediationReply(
      { ...baseReply, pushback: [{ finding: '', reasoning: 'because' }] },
      { expectedJob: job }
    ),
    /pushback\[0\]\.finding must be a non-empty string/
  );

  // Entry is an array, not an object.
  assert.throws(
    () => validateRemediationReply(
      { ...baseReply, pushback: [['X', 'Y']] },
      { expectedJob: job }
    ),
    /pushback\[0\] must be an object/
  );
});

// ── Cross-field semantic invariants ─────────────────────────────────────────
//
// The contract claims: populated `blockers` is a hard exit, so
// `reReview.requested` must be false. Without these tests the contract
// is documentation-only — a contradictory reply slips through and
// corrupts queue state (rereview re-arms while the PR comment also
// claims human intervention is required).

test('validateRemediationReply rejects populated blockers + reReview.requested = true', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 71,
    reviewerModel: 'codex',
    reviewBody: '## Summary\nx',
    reviewPostedAt: '2026-05-02T16:00:00.000Z',
    critical: false,
  });

  assert.throws(
    () => validateRemediationReply({
      kind: REMEDIATION_REPLY_KIND,
      schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
      jobId: job.jobId,
      repo: job.repo,
      prNumber: job.prNumber,
      outcome: 'partial',
      summary: 'Asking for re-review while also marking a hard exit.',
      validation: ['npm test'],
      blockers: [
        { finding: 'Need DBA window', reasoning: 'cannot proceed without it' },
      ],
      reReview: { requested: true, reason: 'wants confirmation' },
    }, { expectedJob: job }),
    /blockers are populated but reReview\.requested is true/
  );
});

test('validateRemediationReply rejects populated operationalBlockers + reReview.requested = true', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 7101,
    reviewerModel: 'codex',
    reviewBody: '## Summary\nx',
    reviewPostedAt: '2026-05-02T16:00:30.000Z',
    critical: false,
  });

  assert.throws(
    () => validateRemediationReply({
      kind: REMEDIATION_REPLY_KIND,
      schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
      jobId: job.jobId,
      repo: job.repo,
      prNumber: job.prNumber,
      outcome: 'partial',
      summary: 'Asking for re-review while also marking an operational hard exit.',
      validation: ['npm test'],
      blockers: [],
      operationalBlockers: [
        { title: 'stale-pr-head', finding: 'Remote PR head moved.', reasoning: 'Patch must be replayed.' },
      ],
      reReview: { requested: true, reason: 'wants confirmation' },
    }, { expectedJob: job }),
    /blockers are populated but reReview\.requested is true/
  );
});

test('validateRemediationReply rejects outcome=blocked with empty blockers', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 72,
    reviewerModel: 'codex',
    reviewBody: '## Summary\nx',
    reviewPostedAt: '2026-05-02T16:01:00.000Z',
    critical: false,
  });

  assert.throws(
    () => validateRemediationReply({
      kind: REMEDIATION_REPLY_KIND,
      schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
      jobId: job.jobId,
      repo: job.repo,
      prNumber: job.prNumber,
      outcome: 'blocked',
      summary: 'Blocked but no blockers listed.',
      validation: [],
      addressed: [],
      pushback: [],
      blockers: [],
      reReview: { requested: false, reason: null },
    }, { expectedJob: job }),
    /outcome is "blocked" but blockers and operationalBlockers are empty/
  );
});

test('validateRemediationReply rejects outcome=blocked with reReview.requested = true', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 73,
    reviewerModel: 'codex',
    reviewBody: '## Summary\nx',
    reviewPostedAt: '2026-05-02T16:02:00.000Z',
    critical: false,
  });

  assert.throws(
    () => validateRemediationReply({
      kind: REMEDIATION_REPLY_KIND,
      schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
      jobId: job.jobId,
      repo: job.repo,
      prNumber: job.prNumber,
      outcome: 'blocked',
      summary: 'Hard exit but also re-queue.',
      validation: [],
      // Note: this trips the populated-blockers-with-rereview rule
      // first; both rules cover this combination.
      blockers: [
        { finding: 'X', reasoning: 'cannot proceed' },
      ],
      reReview: { requested: true, reason: 'still want a pass' },
    }, { expectedJob: job }),
    /blockers are populated but reReview\.requested is true|outcome is "blocked" but reReview\.requested is true/
  );
});

test('validateRemediationReply rejects outcome=completed with non-empty blockers', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 74,
    reviewerModel: 'codex',
    reviewBody: '## Summary\nx',
    reviewPostedAt: '2026-05-02T16:03:00.000Z',
    critical: false,
  });

  assert.throws(
    () => validateRemediationReply({
      kind: REMEDIATION_REPLY_KIND,
      schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
      jobId: job.jobId,
      repo: job.repo,
      prNumber: job.prNumber,
      outcome: 'completed',
      summary: 'Claims completion while listing blockers.',
      validation: ['npm test'],
      blockers: [
        { finding: 'X', reasoning: 'still pending' },
      ],
      reReview: { requested: false, reason: null },
    }, { expectedJob: job }),
    /outcome is "completed" but blockers or operationalBlockers is non-empty/
  );
});

test('validateRemediationReply accepts outcome=blocked with reReview.requested = false and a populated blockers list', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 75,
    reviewerModel: 'codex',
    reviewBody: '## Summary\nx',
    reviewPostedAt: '2026-05-02T16:04:00.000Z',
    critical: false,
  });

  const reply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'blocked',
    summary: 'Hit a hard exit on the destructive migration finding.',
    validation: ['npm test'],
    blockers: [
      {
        finding: 'Reviewer asks for a destructive schema change.',
        reasoning: 'Worker has no authority to schedule a DBA window.',
      },
    ],
    reReview: { requested: false, reason: null },
  };

  assert.deepEqual(validateRemediationReply(reply, { expectedJob: job }), reply);
});

test('validateRemediationReply accepts outcome=blocked with only operationalBlockers populated', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 7501,
    reviewerModel: 'codex',
    reviewBody: '## Summary\nx',
    reviewPostedAt: '2026-05-02T16:04:30.000Z',
    critical: false,
  });

  const reply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'blocked',
    summary: 'Stopped on stale PR head before requesting re-review.',
    validation: ['npm test'],
    blockers: [],
    operationalBlockers: [
      {
        title: 'stale-pr-head',
        finding: 'Remote PR head moved while the worker was running.',
        reasoning: 'The patch needs to be replayed on the fresh PR head.',
      },
    ],
    reReview: { requested: false, reason: null },
  };

  assert.deepEqual(validateRemediationReply(reply, { expectedJob: job }), reply);
});

test('validateRemediationReply accepts an operational-only early exit before per-finding work starts', () => {
  const reviewBody = [
    '## Summary',
    'Two blockers.',
    '',
    '## Blocking Issues',
    '- **First finding**',
    '  - **File:** src/a.mjs',
    '  - **Lines:** 1-5',
    '  - **Problem:** First problem.',
    '- **Second finding**',
    '  - **File:** src/b.mjs',
    '  - **Lines:** 10-20',
    '  - **Problem:** Second problem.',
  ].join('\n');
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 7502,
    reviewerModel: 'codex',
    reviewBody,
    reviewPostedAt: '2026-05-02T16:04:45.000Z',
    critical: false,
  });

  const reply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'blocked',
    summary: 'Stopped before remediation work because the branch audit failed.',
    validation: ['git cherry origin/main HEAD'],
    addressed: [],
    pushback: [],
    blockers: [],
    operationalBlockers: [
      {
        title: 'branch-contamination',
        finding: 'Patch-equivalent commits are already on origin/main.',
        reasoning: 'The operator must replay this remediation on a clean branch head.',
      },
    ],
    reReview: { requested: false, reason: null },
  };

  assert.deepEqual(validateRemediationReply(reply, { expectedJob: job }), reply);
});

test('validateRemediationReply repairs missing-auth misplaced in blockers[]', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 7503,
    reviewerModel: 'codex',
    reviewBody: '## Summary\nx',
    reviewPostedAt: '2026-05-02T16:04:50.000Z',
    critical: false,
  });

  const reply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'blocked',
    summary: 'Stopped before remediation because GitHub auth was unavailable.',
    validation: ['gh auth status'],
    blockers: [
      {
        title: 'missing-auth',
        finding: 'OAuth credentials were unavailable in the worker environment.',
        reasoning: 'The remediation cannot fetch or push without valid auth.',
      },
    ],
    reReview: { requested: false, reason: null },
  };

  const validated = validateRemediationReply(reply, { expectedJob: job });
  assert.deepEqual(validated.blockers, []);
  assert.equal(validated.operationalBlockers.length, 1);
  assert.equal(validated.operationalBlockers[0].title, 'missing-auth');
});

test('validateRemediationReply refuses to silently relocate a blocker when the review finding title collides with an operational title', () => {
  const reviewBody = [
    '## Summary',
    'One blocker.',
    '',
    '## Blocking Issues',
    '- **branch-contamination**',
    '  - **File:** src/kernel/remediation-reply.mjs',
    '  - **Lines:** 1-20',
    '  - **Problem:** The review finding title intentionally collides with an operational title.',
  ].join('\n');
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 7504,
    reviewerModel: 'codex',
    reviewBody,
    reviewPostedAt: '2026-05-02T16:04:55.000Z',
    critical: false,
  });

  assert.throws(
    () => validateRemediationReply({
      kind: REMEDIATION_REPLY_KIND,
      schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
      jobId: job.jobId,
      repo: job.repo,
      prNumber: job.prNumber,
      outcome: 'blocked',
      summary: 'Stopped on the blocking finding.',
      validation: ['npm test'],
      addressed: [],
      pushback: [],
      blockers: [
        {
          title: 'branch-contamination',
          finding: 'The review finding itself is titled branch-contamination.',
          reasoning: 'Human input is required.',
        },
      ],
      reReview: { requested: false, reason: null },
    }, { expectedJob: job }),
    /matches both a known operational blocker title and a blocking review finding title/
  );
});

test('validateRemediationReply preserves legacy replies when blocked/completed invariants only fail under the new schema', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 7505,
    reviewerModel: 'codex',
    reviewBody: '## Summary\nx',
    reviewPostedAt: '2026-05-02T16:05:00.000Z',
    critical: false,
  });

  const legacyCompleted = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'completed',
    summary: 'Legacy artifact with stale blocker text.',
    validation: ['npm test'],
    blockers: ['legacy-string-blocker'],
    reReview: { requested: false, reason: null },
  };
  const legacyBlocked = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'blocked',
    summary: 'Legacy artifact with contradictory rereview state.',
    validation: ['npm test'],
    blockers: ['legacy-string-blocker'],
    reReview: { requested: true, reason: 'Legacy reply kept for re-read compatibility.' },
  };

  assert.deepEqual(validateRemediationReply(legacyCompleted, { expectedJob: job }), legacyCompleted);
  assert.deepEqual(validateRemediationReply(legacyBlocked, { expectedJob: job }), legacyBlocked);
});

// ── Placeholder/template-text rejection ─────────────────────────────────────

test('validateRemediationReply rejects placeholder summary text from the prompt template', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 80,
    reviewerModel: 'codex',
    reviewBody: '## Summary\nx',
    reviewPostedAt: '2026-05-02T17:00:00.000Z',
    critical: false,
  });

  assert.throws(
    () => validateRemediationReply({
      kind: REMEDIATION_REPLY_KIND,
      schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
      jobId: job.jobId,
      repo: job.repo,
      prNumber: job.prNumber,
      outcome: 'completed',
      // Verbatim from the prompt's contract example.
      summary: 'Replace this with a short remediation summary.',
      validation: ['npm test'],
      blockers: [],
      reReview: { requested: false, reason: null },
    }, { expectedJob: job }),
    /summary contains placeholder\/example text/
  );
});

test('validateRemediationReply rejects placeholder text in addressed/pushback/blockers entries', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 81,
    reviewerModel: 'codex',
    reviewBody: '## Summary\nx',
    reviewPostedAt: '2026-05-02T17:01:00.000Z',
    critical: false,
  });

  const baseReply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'completed',
    summary: 'Did the work.',
    validation: ['npm test'],
    pushback: [],
    blockers: [],
    reReview: { requested: true, reason: 'ready' },
  };

  // Placeholder copied from the prompt into addressed[].finding.
  assert.throws(
    () => validateRemediationReply(
      {
        ...baseReply,
        addressed: [
          {
            finding: 'Replace with the review finding this entry addresses.',
            action: 'Real action.',
          },
        ],
      },
      { expectedJob: job }
    ),
    /addressed\[0\]\.finding contains placeholder\/example text/
  );

  // Placeholder copied into addressed[].action.
  assert.throws(
    () => validateRemediationReply(
      {
        ...baseReply,
        addressed: [
          {
            finding: 'Real finding.',
            action: 'Replace with what you did to address it.',
          },
        ],
      },
      { expectedJob: job }
    ),
    /addressed\[0\]\.action contains placeholder\/example text/
  );

  // Placeholder copied into addressed[].files[].
  assert.throws(
    () => validateRemediationReply(
      {
        ...baseReply,
        addressed: [
          {
            finding: 'Real finding.',
            action: 'Real action.',
            files: ['Optional list of files changed for this finding.'],
          },
        ],
      },
      { expectedJob: job }
    ),
    /addressed\[0\]\.files\[0\] contains placeholder\/example text/
  );

  // Placeholder copied into pushback[].finding.
  assert.throws(
    () => validateRemediationReply(
      {
        ...baseReply,
        addressed: [],
        pushback: [
          {
            finding: 'Replace with a finding you deliberately did NOT change the code on.',
            reasoning: 'Out of scope.',
          },
        ],
      },
      { expectedJob: job }
    ),
    /pushback\[0\]\.finding contains placeholder\/example text/
  );

  // Placeholder copied into blockers[].reasoning.
  assert.throws(
    () => validateRemediationReply(
      {
        ...baseReply,
        addressed: [],
        outcome: 'blocked',
        reReview: { requested: false, reason: null },
        blockers: [
          {
            finding: 'Real blocker finding.',
            reasoning: 'Replace with one sharp sentence on why you disagreed.',
          },
        ],
      },
      { expectedJob: job }
    ),
    /blockers\[0\]\.reasoning contains placeholder\/example text/
  );
});

test('validateRemediationReply rejects placeholder text in reReview.reason', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 82,
    reviewerModel: 'codex',
    reviewBody: '## Summary\nx',
    reviewPostedAt: '2026-05-02T17:02:00.000Z',
    critical: false,
  });

  assert.throws(
    () => validateRemediationReply({
      kind: REMEDIATION_REPLY_KIND,
      schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
      jobId: job.jobId,
      repo: job.repo,
      prNumber: job.prNumber,
      outcome: 'completed',
      summary: 'Fixed everything.',
      validation: ['npm test'],
      blockers: [],
      reReview: {
        requested: true,
        reason: 'Replace with the reason this PR should receive another adversarial review pass.',
      },
    }, { expectedJob: job }),
    /reReview\.reason contains placeholder\/example text/
  );
});

// ── Placeholder false-positive guard ────────────────────────────────────────
//
// The earlier prefix-pattern detector rejected any string starting
// with `Replace with…` or `Optional list of files…`. That fired on
// legitimate review language ("Replace with parameterized queries",
// "Replace this regex; it can backtrack exponentially", etc.) and
// would hard-fail real remediation rounds as `invalid-remediation-
// reply`. The exact-string detector below MUST accept these strings.

test('validateRemediationReply accepts legitimate review language that the old prefix detector falsely rejected', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 90,
    reviewerModel: 'codex',
    reviewBody: '## Summary\nx',
    reviewPostedAt: '2026-05-02T18:00:00.000Z',
    critical: false,
  });

  const reply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'completed',
    // Plausible legitimate phrasing the old prefix detector caught.
    summary: 'Replace this regex; it can backtrack exponentially.',
    validation: ['Replace with parameterized queries was applied; npm test green.'],
    addressed: [
      {
        finding: 'Replace this regex; it can backtrack exponentially.',
        action: 'Replace with parameterized queries.',
        files: ['Optional list of files for the migration.'],
      },
    ],
    pushback: [],
    blockers: [],
    reReview: { requested: true, reason: 'Replace this regex was the right fix; ready for re-review.' },
  };

  assert.deepEqual(validateRemediationReply(reply, { expectedJob: job }), reply);
});

// ── Per-finding coverage enforcement ────────────────────────────────────────
//
// The reviewer's blocking findings are the primary contract the worker
// must respond to. The validator parses the `## Blocking Issues` section
// of the review body and verifies the reply records exactly one entry
// per blocking finding across `addressed[]`, `pushback[]`, and
// `blockers[]`. Without this enforcement the prompt's accountability
// contract is documentation-only.

test('validateRemediationReply rejects a reply that fails to account for every blocking finding', () => {
  const reviewBody = [
    '## Summary',
    'Three problems.',
    '',
    '## Blocking Issues',
    '- File: src/a.mjs',
    '  Lines: 1-5',
    '  Problem: First problem.',
    '- File: src/b.mjs',
    '  Lines: 10-20',
    '  Problem: Second problem.',
    '- File: src/c.mjs',
    '  Lines: 30-40',
    '  Problem: Third problem.',
  ].join('\n');

  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 91,
    reviewerModel: 'codex',
    reviewBody,
    reviewPostedAt: '2026-05-02T18:01:00.000Z',
    critical: false,
  });

  assert.throws(
    () => validateRemediationReply({
      kind: REMEDIATION_REPLY_KIND,
      schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
      jobId: job.jobId,
      repo: job.repo,
      prNumber: job.prNumber,
      outcome: 'completed',
      summary: 'Fixed two of three.',
      validation: ['npm test'],
      addressed: [
        { finding: 'First problem.', action: 'Fixed.' },
        { finding: 'Second problem.', action: 'Fixed.' },
      ],
      pushback: [],
      blockers: [],
      reReview: { requested: true, reason: 'Two of three addressed.' },
    }, { expectedJob: job }),
    /does not account for every blocking finding.*review has 3 blocking issue\(s\), reply records 2/
  );
});

test('validateRemediationReply rejects skipped coverage for Title-led blocking findings', () => {
  const reviewBody = [
    '## Summary',
    'Two problems.',
    '',
    '## Blocking Issues',
    '- Title: Retry path can double-submit',
    '  File: src/a.mjs',
    '  Lines: 1-5',
    '  Problem: First problem.',
    '- Title: Missing auth guard',
    '  File: src/b.mjs',
    '  Lines: 10-20',
    '  Problem: Second problem.',
  ].join('\n');

  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 97,
    reviewerModel: 'codex',
    reviewBody,
    reviewPostedAt: '2026-05-02T18:07:00.000Z',
    critical: false,
  });

  assert.throws(
    () => validateRemediationReply({
      kind: REMEDIATION_REPLY_KIND,
      schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
      jobId: job.jobId,
      repo: job.repo,
      prNumber: job.prNumber,
      outcome: 'completed',
      summary: 'Fixed one of two.',
      validation: ['npm test'],
      addressed: [{ finding: 'First problem.', action: 'Fixed.' }],
      pushback: [],
      blockers: [],
      reReview: { requested: true, reason: 'One addressed.' },
    }, { expectedJob: job }),
    /does not account for every blocking finding.*review has 2 blocking issue\(s\), reply records 1/
  );
});

test('validateRemediationReply accepts titled non-blocking findings as extra addressed entries', () => {
  const reviewBody = [
    '## Summary',
    'One blocker and two polish findings.',
    '',
    '## Blocking Issues',
    '- **Migration registry diverges from spec**',
    '  - **File:** docs/SPEC.md',
    '  - **Lines:** 10-20',
    '  - **Problem:** Spec omits the new migration.',
    '',
    '## Non-blocking Issues',
    '- **Nullable owner_user weakens new uniqueness key**',
    '  - **File:** platform/session-ledger/migration.sql',
    '  - **Lines:** 8-13',
    '  - **Problem:** NULL owner rows are not explicit in the index predicate.',
    '- **Whitelist rejects MUC colon-delimited profile_identity**',
    '  - **File:** modules/agent-runtime/browserfacade/profile_resolver.go',
    '  - **Lines:** 106-112',
    '  - **Problem:** The hardening rejects a known adjacent identity shape.',
  ].join('\n');

  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 99,
    reviewerModel: 'codex',
    reviewBody,
    reviewPostedAt: '2026-05-02T18:09:00.000Z',
    critical: false,
  });

  const reply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'completed',
    summary: 'Fixed the blocker and handled the non-blocking findings too.',
    validation: ['npm test'],
    addressed: [
      {
        title: 'Migration registry diverges from spec',
        finding: 'Spec omits the new migration.',
        action: 'Updated the migration registry docs.',
      },
      {
        title: 'Nullable owner_user weakens new uniqueness key',
        finding: 'NULL owner rows are not explicit in the index predicate.',
        action: 'Made the index predicate explicit.',
      },
      {
        title: 'Whitelist rejects MUC colon-delimited profile_identity',
        finding: 'The hardening rejects a known adjacent identity shape.',
        action: 'Allowed the MUC identity delimiter for profile identities.',
      },
    ],
    pushback: [],
    blockers: [],
    reReview: { requested: true, reason: 'Blocking and non-blocking findings are addressed.' },
  };

  assert.deepEqual(validateRemediationReply(reply, { expectedJob: job }), reply);
});

test('validateRemediationReply does not exempt blocking coverage when blocking and non-blocking titles collide', () => {
  const reviewBody = [
    '## Summary',
    'One blocker and one note share a title.',
    '',
    '## Blocking Issues',
    '- **Shared Title**',
    '  - **Problem:** Blocking variant.',
    '',
    '## Non-blocking Issues',
    '- **Shared Title**',
    '  - **Problem:** Non-blocking variant.',
  ].join('\n');

  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 100,
    reviewerModel: 'codex',
    reviewBody,
    reviewPostedAt: '2026-05-02T18:10:00.000Z',
    critical: false,
  });

  const reply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'completed',
    summary: 'Fixed the blocker.',
    validation: ['npm test'],
    addressed: [
      {
        title: 'Shared Title',
        finding: 'Blocking variant.',
        action: 'Fixed the blocking issue.',
      },
    ],
    pushback: [],
    blockers: [],
    reReview: { requested: true, reason: 'Blocking finding is addressed.' },
  };

  assert.deepEqual(validateRemediationReply(reply, { expectedJob: job }), reply);
});

test('validateRemediationReply does not split Title-led findings on prose File mentions', () => {
  const reviewBody = [
    '## Summary',
    'One parser problem.',
    '',
    '## Blocking Issues',
    '- Title: Parser ghost finding boundary',
    '  File: src/a.mjs',
    '  Lines: 1-5',
    '  Problem: Continuation prose can mention another path.',
    '  File: src/b.mjs is also affected by the same recommendation text.',
    '  Recommended fix: Keep prose mentions inside the active finding.',
  ].join('\n');

  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 98,
    reviewerModel: 'codex',
    reviewBody,
    reviewPostedAt: '2026-05-02T18:08:00.000Z',
    critical: false,
  });

  const reply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'completed',
    summary: 'Fixed the parser boundary bug.',
    validation: ['npm test'],
    addressed: [
      {
        title: 'Parser ghost finding boundary',
        finding: 'Parser ghost finding boundary',
        action: 'Dashless File prose no longer starts a new finding.',
      },
    ],
    pushback: [],
    blockers: [],
    reReview: { requested: true, reason: 'Ready.' },
  };

  assert.deepEqual(validateRemediationReply(reply, { expectedJob: job }), reply);
});

test('validateRemediationReply accepts a reply that accounts for every blocking finding (one per list permitted)', () => {
  const reviewBody = [
    '## Summary',
    'Two problems.',
    '',
    '## Blocking Issues',
    '- File: src/a.mjs',
    '  Problem: First.',
    '- File: src/b.mjs',
    '  Problem: Second.',
  ].join('\n');

  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 92,
    reviewerModel: 'codex',
    reviewBody,
    reviewPostedAt: '2026-05-02T18:02:00.000Z',
    critical: false,
  });

  const reply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'completed',
    summary: 'One fixed; pushed back on the other.',
    validation: ['npm test'],
    addressed: [{ finding: 'First.', action: 'Fixed.' }],
    pushback: [{ finding: 'Second.', reasoning: 'Out of scope for this PR.' }],
    blockers: [],
    reReview: { requested: true, reason: 'One addressed, one deliberately deferred.' },
  };

  assert.deepEqual(validateRemediationReply(reply, { expectedJob: job }), reply);
});

test('validateRemediationReply tolerates two distinct findings that collapse to the same paraphrase', () => {
  // Two distinct review findings (different files, same root cause)
  // can legitimately reduce to the same `finding` string in the
  // worker reply. Free-form-text uniqueness was previously enforced
  // here and rejected such replies; that check was removed because
  // distinct strings are not the same as correct strings, so the
  // dedup added no real coverage and produced false rejections.
  const reviewBody = [
    '## Summary',
    'Same bug, two files.',
    '',
    '## Blocking Issues',
    '- File: src/a.mjs',
    '  Problem: Null pointer dereference on retry.',
    '- File: src/b.mjs',
    '  Problem: Null pointer dereference on retry.',
  ].join('\n');

  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 93,
    reviewerModel: 'codex',
    reviewBody,
    reviewPostedAt: '2026-05-02T18:03:00.000Z',
    critical: false,
  });

  const reply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'completed',
    summary: 'Fixed the null deref in both files.',
    validation: ['npm test'],
    addressed: [
      { finding: 'Null pointer dereference on retry.', action: 'Guarded the retry path in src/a.mjs.' },
      { finding: 'Null pointer dereference on retry.', action: 'Guarded the retry path in src/b.mjs.' },
    ],
    pushback: [],
    blockers: [],
    reReview: { requested: true, reason: 'Ready.' },
  };

  assert.deepEqual(validateRemediationReply(reply, { expectedJob: job }), reply);
});

test('validateRemediationReply skips coverage enforcement when blocking section is empty (`- None.` sentinel)', () => {
  // The reviewer prompt mandates `- None.` as the explicit empty
  // sentinel for any zero-finding section. The coverage validator
  // must recognize it as zero findings; otherwise every valid
  // remediation reply for a clean review would fail validation and
  // be routed through `invalid-remediation-reply` instead of
  // rereview, stalling the convergence loop.
  const reviewBody = [
    '## Summary',
    'No blockers found.',
    '',
    '## Blocking Issues',
    '- None.',
    '',
    '## Non-blocking Issues',
    '- File: src/a.mjs',
    '  Problem: Style nit.',
    '',
    '## Verdict',
    'Comment only',
  ].join('\n');

  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 95,
    reviewerModel: 'codex',
    reviewBody,
    reviewPostedAt: '2026-05-02T18:05:00.000Z',
    critical: false,
  });

  // Worker opts into the new schema with empty addressed[]/pushback[]
  // because there are zero blocking findings to address. This is the
  // exact shape that previously failed (counted `- None.` as 1 finding,
  // demanded 1 entry, rejected as `invalid-remediation-reply`).
  const reply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'completed',
    summary: 'No blocking findings; nothing to address.',
    validation: ['npm test'],
    addressed: [],
    pushback: [],
    blockers: [],
    reReview: { requested: true, reason: 'Clean review; ready to confirm.' },
  };

  assert.deepEqual(validateRemediationReply(reply, { expectedJob: job }), reply);
});

test('validateRemediationReply counts each issue once when fields are emitted as five top-level bullets per issue', () => {
  // The reviewer prompt does not mandate the indented-continuation
  // style. A compliant review can emit each per-issue field as its
  // own top-level `- ` bullet. The previous validator counted every
  // top-level `- ` line as a finding, so a single issue rendered as
  // five field bullets was miscounted as five findings, forcing the
  // worker to fabricate four extra accountability entries to pass.
  const reviewBody = [
    '## Summary',
    'Two issues, each rendered as five top-level field bullets.',
    '',
    '## Blocking Issues',
    '- File: src/a.mjs',
    '- Lines: 1-5',
    '- Problem: First problem.',
    '- Why it matters: First risk.',
    '- Recommended fix: First fix.',
    '- File: src/b.mjs',
    '- Lines: 10-20',
    '- Problem: Second problem.',
    '- Why it matters: Second risk.',
    '- Recommended fix: Second fix.',
  ].join('\n');

  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 96,
    reviewerModel: 'codex',
    reviewBody,
    reviewPostedAt: '2026-05-02T18:06:00.000Z',
    critical: false,
  });

  const reply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'completed',
    summary: 'Fixed both findings.',
    validation: ['npm test'],
    addressed: [
      { finding: 'First problem.', action: 'Applied first fix.' },
      { finding: 'Second problem.', action: 'Applied second fix.' },
    ],
    pushback: [],
    blockers: [],
    reReview: { requested: true, reason: 'Ready.' },
  };

  assert.deepEqual(validateRemediationReply(reply, { expectedJob: job }), reply);
});

test('validateRemediationReply skips coverage enforcement on legacy replies that omit addressed[]/pushback[]', () => {
  const reviewBody = [
    '## Summary',
    'Two problems.',
    '',
    '## Blocking Issues',
    '- File: src/a.mjs',
    '  Problem: First.',
    '- File: src/b.mjs',
    '  Problem: Second.',
  ].join('\n');

  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 94,
    reviewerModel: 'codex',
    reviewBody,
    reviewPostedAt: '2026-05-02T18:04:00.000Z',
    critical: false,
  });

  // Legacy reply: no addressed[], no pushback[], legacy string-form
  // blockers. Coverage check is skipped because the reply does not opt
  // into the new schema. This is what previously-persisted reply
  // artifacts on disk look like.
  const legacyReply = {
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'completed',
    summary: 'Did the work.',
    validation: ['npm test'],
    blockers: [],
    reReview: { requested: true, reason: 'Ready.' },
  };

  assert.deepEqual(validateRemediationReply(legacyReply, { expectedJob: job }), legacyReply);
});

test('readRemediationReplyArtifact parses and validates the durable remediation reply file', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 42,
    reviewerModel: 'codex',
    linearTicketId: 'FIXTURE-42',
    reviewBody: '## Summary\nTighten null handling.',
    reviewPostedAt: '2026-04-21T07:46:00.000Z',
    critical: false,
  });
  const replyPath = path.join(rootDir, 'reply.json');
  const reply = buildRemediationReply({
    job,
    outcome: 'completed',
    summary: 'Patched null handling and added a regression test.',
    validation: ['npm test'],
    blockers: [],
    reReviewRequested: false,
  });

  writeFileSync(replyPath, `${JSON.stringify(reply, null, 2)}\n`, 'utf8');

  assert.deepEqual(readRemediationReplyArtifact(replyPath, { expectedJob: job }), reply);
});

test('readRemediationReplyArtifact wraps filesystem errors with artifact and job context', () => {
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 42,
    reviewerModel: 'codex',
    linearTicketId: 'FIXTURE-42',
    reviewBody: '## Summary\nTighten null handling.',
    reviewPostedAt: '2026-04-21T07:46:00.000Z',
    critical: false,
  });

  assert.throws(
    () => readRemediationReplyArtifact('/tmp/missing-reply.json', { expectedJob: job }),
    /Failed to read remediation reply artifact at \/tmp\/missing-reply\.json for job .* \(laceyenterprises\/clio#42\): ENOENT/
  );
});

test('readRemediationReplyArtifact wraps parse and validation errors with artifact context', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const job = buildFollowUpJob({
    repo: 'laceyenterprises/clio',
    prNumber: 42,
    reviewerModel: 'codex',
    linearTicketId: 'FIXTURE-42',
    reviewBody: '## Summary\nTighten null handling.',
    reviewPostedAt: '2026-04-21T07:46:00.000Z',
    critical: false,
  });
  const badJsonPath = path.join(rootDir, 'bad-reply.json');
  const invalidReplyPath = path.join(rootDir, 'invalid-reply.json');

  writeFileSync(badJsonPath, '{not-json}\n', 'utf8');
  writeFileSync(invalidReplyPath, `${JSON.stringify({
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'completed',
    summary: 'Patched null handling.',
    validation: ['npm test', { command: 'npm run lint' }],
    blockers: [],
    reReview: {
      requested: false,
      reason: null,
    },
  }, null, 2)}\n`, 'utf8');

  assert.throws(
    () => readRemediationReplyArtifact(badJsonPath, { expectedJob: job }),
    /Failed to read remediation reply artifact at .*bad-reply\.json.*JSON.*position|Failed to read remediation reply artifact at .*bad-reply\.json.*Expected property name/
  );
  assert.throws(
    () => readRemediationReplyArtifact(invalidReplyPath, { expectedJob: job }),
    /Failed to read remediation reply artifact at .*invalid-reply\.json.*validation\[1\] must be a non-empty string/
  );
});

test('salvagePartialRemediationReply returns null when the file is not parseable JSON', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const replyPath = path.join(rootDir, 'reply.json');
  writeFileSync(replyPath, '{ not-json', 'utf8');
  assert.equal(salvagePartialRemediationReply(replyPath), null);
});

test('salvagePartialRemediationReply returns null when the JSON is not an object', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const replyPath = path.join(rootDir, 'reply.json');
  writeFileSync(replyPath, '"a string"', 'utf8');
  assert.equal(salvagePartialRemediationReply(replyPath), null);
  writeFileSync(replyPath, '[1,2,3]', 'utf8');
  assert.equal(salvagePartialRemediationReply(replyPath), null);
});

test('salvagePartialRemediationReply returns null when the JSON object has no renderable fields', () => {
  // Garbage object — no summary / addressed / pushback / blockers /
  // validation. Salvage path returns null so the renderer falls back
  // to the plain failure message.
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const replyPath = path.join(rootDir, 'reply.json');
  writeFileSync(replyPath, JSON.stringify({ kind: 'something-else', random: 'noise' }), 'utf8');
  assert.equal(salvagePartialRemediationReply(replyPath), null);
});

test('salvagePartialRemediationReply extracts renderable fields from a malformed reply', () => {
  // The exact failure mode that landed PR #168 in failed/: the worker
  // produced a structurally valid JSON with addressed[] entries and a
  // summary, but reReview.reason was null while requested was true so
  // strict validation rejected it. The salvage path should still
  // return the renderable subset.
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const replyPath = path.join(rootDir, 'reply.json');
  writeFileSync(replyPath, JSON.stringify({
    kind: REMEDIATION_REPLY_KIND,
    schemaVersion: REMEDIATION_REPLY_SCHEMA_VERSION,
    jobId: 'lac__demo-pr-168-2026-05-04T03-05-43-585Z',
    repo: 'laceyenterprises/agent-os',
    prNumber: 168,
    outcome: 'completed',
    summary: 'Preserved opened_at; idempotent events; cascade verified.',
    validation: ['python3 platform/session-ledger/tests/test_turn_observability.py'],
    addressed: [
      {
        finding: 'turn_attempts upsert overwrites opened_at on partial updates.',
        action: 'Changed conflict update to preserve opened_at and other nullable fields.',
        files: ['platform/session-ledger/src/session_ledger/db.py'],
      },
    ],
    pushback: [],
    blockers: [],
    reReview: { requested: true, reason: null },
  }), 'utf8');

  const partial = salvagePartialRemediationReply(replyPath);
  assert.ok(partial, 'salvage must return a partial reply object');
  assert.equal(partial.summary, 'Preserved opened_at; idempotent events; cascade verified.');
  assert.deepEqual(partial.validation, ['python3 platform/session-ledger/tests/test_turn_observability.py']);
  assert.equal(partial.addressed.length, 1);
  assert.equal(partial.addressed[0].finding, 'turn_attempts upsert overwrites opened_at on partial updates.');
  // Empty arrays should be omitted (so the renderer doesn't print an
  // empty section header).
  assert.equal(partial.pushback, undefined);
  assert.equal(partial.blockers, undefined);
});

test('salvagePartialRemediationReply drops malformed entries inside arrays', () => {
  // Type-checks per entry: a wrong-shape addressed item must be
  // filtered out so the renderer never receives a half-formed object.
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const replyPath = path.join(rootDir, 'reply.json');
  writeFileSync(replyPath, JSON.stringify({
    summary: 'mixed',
    addressed: [
      { finding: 'good', action: 'fixed it' },
      { finding: 'no action' }, // missing action
      'string-not-object', // not an object
      { finding: '', action: 'empty finding' }, // empty finding
    ],
    blockers: [
      'legacy-string-blocker',
      { finding: 'structured-blocker', reasoning: 'why' },
      { reasoning: 'no finding' }, // missing finding
    ],
  }), 'utf8');

  const partial = salvagePartialRemediationReply(replyPath);
  assert.ok(partial);
  assert.equal(partial.addressed.length, 1);
  assert.equal(partial.addressed[0].action, 'fixed it');
  assert.equal(partial.blockers.length, 2);
});

test('markFollowUpJobCompleted moves an in-progress job into completed with reconciliation context', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation', ...makeJobInput(rootDir) });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });

  const completed = markFollowUpJobCompleted({
    rootDir,
    jobPath: claimed.jobPath,
    completedAt: '2026-04-21T10:07:00.000Z',
    completion: {
      source: 'codex-output-last-message',
      finalMessagePath: 'data/follow-up-jobs/workspaces/job/.adversarial-follow-up/codex-last-message.md',
    },
  });

  assert.match(completed.jobPath, /data\/follow-up-jobs\/completed\/.+\.json$/);
  assert.equal(completed.job.status, 'completed');
  assert.equal(completed.job.completedAt, '2026-04-21T10:07:00.000Z');
  assert.equal(completed.job.completion.source, 'codex-output-last-message');
  assert.equal(existsSync(claimed.jobPath), false);
});

test('markFollowUpJobCompleted preserves metadata for finishedAt/completionPreview callers', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation', ...makeJobInput(rootDir) });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });
  writeFollowUpJob(claimed.jobPath, {
    ...claimed.job,
    remediationWorker: {
      model: 'codex',
      state: 'spawned',
      processId: 8123,
    },
  });

  const completed = markFollowUpJobCompleted({
    rootDir,
    jobPath: claimed.jobPath,
    finishedAt: '2026-04-21T10:07:00.000Z',
    completionPreview: 'Patched auth refresh path.',
  });

  assert.equal(completed.job.completedAt, '2026-04-21T10:07:00.000Z');
  assert.equal(completed.job.completion.preview, 'Patched auth refresh path.');
  assert.equal(completed.job.remediationWorker.processId, 8123);
});

test('markFollowUpJobCompleted is idempotent when the completed record already exists', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation', ...makeJobInput(rootDir) });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });

  const completed = markFollowUpJobCompleted({
    rootDir,
    jobPath: claimed.jobPath,
    completedAt: '2026-04-21T10:07:00.000Z',
    completion: { source: 'codex-output-last-message' },
  });

  const repeated = markFollowUpJobCompleted({
    rootDir,
    jobPath: claimed.jobPath,
    completedAt: '2026-04-21T10:08:00.000Z',
    completion: { source: 'ignored-second-pass' },
  });

  assert.equal(repeated.jobPath, completed.jobPath);
  assert.deepEqual(repeated.job, readFollowUpJob(completed.jobPath));
  assert.equal(repeated.job.completedAt, '2026-04-21T10:07:00.000Z');
  assert.equal(repeated.job.completion.source, 'codex-output-last-message');
});

test('markFollowUpJobCompleted preserves an existing terminal record even if a stale in-progress source still exists', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation', ...makeJobInput(rootDir) });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });

  const completed = markFollowUpJobCompleted({
    rootDir,
    jobPath: claimed.jobPath,
    completedAt: '2026-04-21T10:07:00.000Z',
    completion: { source: 'codex-output-last-message', winner: 'first-writer' },
  });

  const staleCopy = {
    ...completed.job,
    status: 'in_progress',
    completedAt: undefined,
    completion: undefined,
  };
  writeFileSync(claimed.jobPath, `${JSON.stringify(staleCopy, null, 2)}\n`, 'utf8');

  const repeated = markFollowUpJobCompleted({
    rootDir,
    jobPath: claimed.jobPath,
    completedAt: '2026-04-21T10:08:00.000Z',
    completion: { source: 'ignored-second-pass', winner: 'second-writer' },
  });

  const persisted = readFollowUpJob(completed.jobPath);
  assert.equal(repeated.jobPath, completed.jobPath);
  assert.deepEqual(repeated.job, persisted);
  assert.equal(persisted.completedAt, '2026-04-21T10:07:00.000Z');
  assert.equal(persisted.completion.winner, 'first-writer');
  assert.equal(existsSync(claimed.jobPath), false);
});

test('markFollowUpJobFailed preserves an existing terminal record even if a stale in-progress source still exists', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation', ...makeJobInput(rootDir) });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });

  const failed = markFollowUpJobFailed({
    rootDir,
    jobPath: claimed.jobPath,
    error: new Error('first failure'),
    failedAt: '2026-04-21T10:05:00.000Z',
  });

  const staleCopy = {
    ...failed.job,
    status: 'in_progress',
    failedAt: undefined,
    failure: undefined,
  };
  writeFileSync(claimed.jobPath, `${JSON.stringify(staleCopy, null, 2)}\n`, 'utf8');

  const repeated = markFollowUpJobFailed({
    rootDir,
    jobPath: claimed.jobPath,
    error: new Error('second failure'),
    failedAt: '2026-04-21T10:06:00.000Z',
  });

  const persisted = readFollowUpJob(failed.jobPath);
  assert.equal(repeated.jobPath, failed.jobPath);
  assert.deepEqual(repeated.job, persisted);
  assert.equal(persisted.failedAt, '2026-04-21T10:05:00.000Z');
  assert.equal(persisted.failure.message, 'first failure');
  assert.equal(existsSync(claimed.jobPath), false);
});

test('requeueFollowUpJobForNextRound moves a completed job back to pending for the next bounded round', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation',
    ...makeJobInput(rootDir),
    maxRemediationRounds: 2,
  });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });
  const completed = markFollowUpJobCompleted({
    rootDir,
    jobPath: claimed.jobPath,
    finishedAt: '2026-04-21T10:05:00.000Z',
    completionPreview: 'Patched auth refresh path.',
    reReview: {
      requested: true,
      status: 'pending',
      reason: 'Needs another adversarial pass.',
      triggered: true,
      outcomeReason: null,
      reviewRow: null,
      requestedAt: '2026-04-21T10:05:00.000Z',
    },
  });

  const requeued = requeueFollowUpJobForNextRound({
    rootDir,
    jobPath: completed.jobPath,
    requestedAt: '2026-04-21T10:06:00.000Z',
    requestedBy: 'operator',
    reason: 'Reviewer requested another bounded pass.',
  });

  assert.match(requeued.jobPath, /data\/follow-up-jobs\/pending\/.+\.json$/);
  assert.equal(requeued.job.status, 'pending');
  assert.equal(requeued.job.remediationPlan.currentRound, 1);
  assert.equal(requeued.job.remediationPlan.nextAction.round, 2);
  assert.equal(requeued.job.remediationPlan.nextAction.requestedBy, 'operator');
});

for (const maxRounds of [1, 3]) {
  test(`requeue refuses a completed comment-only final handoff without mutation (budget ${maxRounds})`, (t) => {
    const rootDir = mkdtempSync(path.join(tmpdir(), 'final-round-requeue-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    createFollowUpJob({ branch: 'fixture/remediation', rootDir, repo: 'fixture/repo', prNumber: 42, reviewerModel: 'codex',
      revisionRef: 'a'.repeat(40), reviewBody: '## Verdict\nComment only', maxRemediationRounds: maxRounds });
    const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-01-01T10:00:00.000Z' });
    const completed = markFollowUpJobCompleted({ rootDir, jobPath: claimed.jobPath,
      finishedAt: '2026-01-01T10:05:00.000Z', resultingHeadSha: 'b'.repeat(40),
      reReview: { requested: false, status: 'suppressed', suppressed: 'comment-only-final-round' },
      jobUpdates: { finalRound: 'comment-only' },
    });
    const before = readFileSync(completed.jobPath, 'utf8');
    for (const requestedBy of ['watcher-ci-admission', 'operator']) {
      assert.throws(() => requeueFollowUpJobForNextRound({ rootDir, jobPath: completed.jobPath, requestedBy }),
        /Cannot requeue .*completed:comment-only-final-round/);
      assert.equal(readFileSync(completed.jobPath, 'utf8'), before);
      assert.equal(readFollowUpJob(completed.jobPath).remediationPlan.rounds[0].state, 'completed');
      assert.equal(readFollowUpJob(completed.jobPath).remediationPlan.rounds[0].resultingHeadSha, 'b'.repeat(40));
      assert.equal(existsSync(path.join(rootDir, 'data/follow-up-jobs/stopped', `${completed.job.jobId}.json`)), false);
    }
  });
}

test('suppression without finalRound retains ordinary no-progress handling', (t) => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'partial-final-round-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  createFollowUpJob({ branch: 'fixture/remediation', ...makeJobInput(rootDir), maxRemediationRounds: 3 });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-01-01T10:00:00.000Z' });
  const completed = markFollowUpJobCompleted({ rootDir, jobPath: claimed.jobPath,
    reReview: { requested: false, suppressed: 'comment-only-final-round' },
  });
  assert.notEqual(completed.job.finalRound, 'comment-only');
  const result = requeueFollowUpJobForNextRound({ rootDir, jobPath: completed.jobPath });
  assert.equal(result.job.status, 'stopped');
  assert.equal(result.job.remediationPlan.stop.code, 'no-progress');
});

test('requeueFollowUpJobForNextRound stops a completed job when no durable re-review request was recorded', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation',
    ...makeJobInput(rootDir),
    maxRemediationRounds: 2,
  });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });
  const completed = markFollowUpJobCompleted({
    rootDir,
    jobPath: claimed.jobPath,
    finishedAt: '2026-04-21T10:05:00.000Z',
    completionPreview: 'Patched auth refresh path.',
    reReview: {
      requested: false,
      status: 'not-requested',
      reason: null,
      triggered: false,
      outcomeReason: 'reply-did-not-request-rereview',
      reviewRow: null,
      requestedAt: null,
    },
  });

  const stopped = requeueFollowUpJobForNextRound({
    rootDir,
    jobPath: completed.jobPath,
    requestedAt: '2026-04-21T10:06:00.000Z',
    requestedBy: 'operator',
    reason: 'Trying another round anyway.',
  });

  assert.match(stopped.jobPath, /data\/follow-up-jobs\/stopped\/.+\.json$/);
  assert.equal(stopped.job.status, 'stopped');
  assert.equal(stopped.job.remediationPlan.stop.code, 'no-progress');
  assert.match(stopped.job.remediationPlan.stop.reason, /No durable re-review request/);
});

test('requeueFollowUpJobForNextRound stops the job once the round cap is reached', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation',
    ...makeJobInput(rootDir),
    maxRemediationRounds: 1,
  });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });
  const completed = markFollowUpJobCompleted({
    rootDir,
    jobPath: claimed.jobPath,
    finishedAt: '2026-04-21T10:05:00.000Z',
    completionPreview: 'Patched auth refresh path.',
  });

  const stopped = requeueFollowUpJobForNextRound({
    rootDir,
    jobPath: completed.jobPath,
    requestedAt: '2026-04-21T10:06:00.000Z',
    reason: 'Operator requested another round even though the cap was reached.',
  });

  assert.match(stopped.jobPath, /data\/follow-up-jobs\/stopped\/.+\.json$/);
  assert.equal(stopped.job.status, 'stopped');
  assert.equal(stopped.job.remediationPlan.stop.code, 'max-rounds-reached');
  assert.match(stopped.job.remediationPlan.stopReason, /Reached max remediation rounds \(1\/1\)/);
});

test('requeueFollowUpJobForNextRound rejects non-terminal source statuses', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const created = createFollowUpJob({ branch: 'fixture/remediation', ...makeJobInput(rootDir) });

  assert.throws(
    () => requeueFollowUpJobForNextRound({
      rootDir,
      jobPath: created.jobPath,
    }),
    /Cannot requeue follow-up job .* from status pending/
  );
});

test('requeueFollowUpJobForNextRound rejects in_progress source statuses with the active-job error message — status-drift regression (2026-05-31)', () => {
  // Before consolidating onto `isActiveFollowUpJobStatus`, the
  // `'pending' || 'inProgress'` active-guard missed the underscore
  // form the writers actually produce, so the throw fell through to
  // the generic "not in {completed,failed,stopped}" branch. End user
  // saw the same error text, but the duplicate logic obscured intent.
  // Pin the underscore form so the active-guard branch is the one
  // that fires.
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation', ...makeJobInput(rootDir) });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-05-31T08:09:04.440Z' });
  // claimNextFollowUpJob writes status='in_progress' (underscore).
  // Sanity-check that assumption so this regression test stays
  // anchored if a future helper change moves the spelling.
  const onDisk = JSON.parse(readFileSync(claimed.jobPath, 'utf8'));
  assert.equal(onDisk.status, 'in_progress');

  assert.throws(
    () => requeueFollowUpJobForNextRound({
      rootDir,
      jobPath: claimed.jobPath,
    }),
    /Cannot requeue follow-up job .* from status in_progress/
  );
});

test('requeueFollowUpJobForNextRound accepts failed terminal jobs', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation',
    ...makeJobInput(rootDir),
    maxRemediationRounds: 2,
  });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });
  const failed = markFollowUpJobFailed({
    rootDir,
    jobPath: claimed.jobPath,
    failedAt: '2026-04-21T10:05:00.000Z',
    errorMessage: 'boom',
  });

  const requeued = requeueFollowUpJobForNextRound({
    rootDir,
    jobPath: failed.jobPath,
    requestedAt: '2026-04-21T10:06:00.000Z',
    requestedBy: 'operator',
    reason: 'Retry after failure.',
  });

  assert.equal(requeued.job.status, 'pending');
});

async function activeStopCode(job) {
  const decision = await activeRemediationStopDecision({
    lifecycle: { prState: 'open', source: 'live' },
    liveness: { state: 'active' },
    job,
  });
  return decision?.stopCode ?? null;
}

test('requeueFollowUpJobForNextRound accepts stopped:max-rounds-reached jobs after a budget bump', async () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation',
    ...makeJobInput(rootDir),
    maxRemediationRounds: 1,
  });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });
  const stopped = markFollowUpJobStopped({
    rootDir,
    jobPath: claimed.jobPath,
    stoppedAt: '2026-04-21T10:05:00.000Z',
    stopCode: 'max-rounds-reached',
    sourceStatus: 'in_progress',
    stopReason: 'cap reached',
  });
  const job = readFollowUpJob(stopped.jobPath);
  job.remediationPlan.maxRounds = 2;
  writeFollowUpJob(stopped.jobPath, job);

  const requeued = requeueFollowUpJobForNextRound({
    rootDir,
    jobPath: stopped.jobPath,
    requestedAt: '2026-04-21T10:06:00.000Z',
    requestedBy: 'operator',
    reason: 'Budget bumped.',
  });

  assert.equal(requeued.job.status, 'pending');
  assert.equal(requeued.job.remediationPlan.stop, null);
  const next = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:07:00.000Z' });
  assert.equal(next.job.remediationPlan.currentRound, 2);
  assert.equal(next.job.remediationPlan.stop, null);
  assert.equal(await activeStopCode(next.job), null);
});

test('claiming a pending job clears a stale max-rounds stop left by an earlier requeue', async () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const created = createFollowUpJob({ branch: 'fixture/remediation',
    ...makeJobInput(rootDir),
    maxRemediationRounds: 2,
  });
  // A job requeued before requeueFollowUpJobForNextRound cleared `stop`
  // still sits in pending/ with the old max-rounds-reached record.
  const pending = readFollowUpJob(created.jobPath);
  pending.remediationPlan.stop = {
    code: 'max-rounds-reached',
    stoppedAt: '2026-04-21T10:05:00.000Z',
    stoppedBy: 'system',
    sourceStatus: 'in_progress',
  };
  writeFollowUpJob(created.jobPath, pending);
  assert.equal(await activeStopCode(pending), 'max-rounds-reached');

  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:07:00.000Z' });
  assert.equal(claimed.job.status, 'in_progress');
  assert.equal(claimed.job.remediationPlan.stop, null);
  assert.equal(readFollowUpJob(claimed.jobPath).remediationPlan.stop, null);
  assert.equal(await activeStopCode(claimed.job), null);
});

test('stopping a spawned remediation worker keeps its partial Codex usage', (t) => {
  const rootDir = makeTempRoot(t);
  const inputHead = 'a'.repeat(40);
  createFollowUpJob({ revisionRef: inputHead, branch: 'fixture/remediation', ...makeJobInput(rootDir) });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-09-27T03:00:00Z' });
  const logPath = path.join(rootDir, 'worker.jsonl');
  writeFileSync(logPath, JSON.stringify({ type: 'event_msg', payload: { type: 'token_count',
    info: { total_token_usage: { input_tokens: 100, output_tokens: 20,
      cached_input_tokens: 70, reasoning_output_tokens: 5 } } } }));
  const spawned = markFollowUpJobSpawned({ rootDir, jobPath: claimed.jobPath,
    worker: { model: 'codex', resolvedModel: 'gpt-6-sol', workspaceDir: rootDir,
      processId: 42, logPath }, spawnedAt: '2026-09-27T03:00:00Z' });
  markFollowUpJobStopped({ rootDir, jobPath: spawned.jobPath,
    stoppedAt: '2026-09-27T03:01:00Z', stopCode: 'operator-cancelled',
    sourceStatus: 'in_progress', stopReason: 'cancelled' });
  const db = openReviewStateDb(rootDir);
  try {
    const row = db.prepare("SELECT * FROM reviewer_passes WHERE pass_kind = 'remediation'").get();
    assert.equal(row.status, 'cancelled');
    assert.equal(row.head_sha, inputHead);
    assert.equal(row.token_total, 120);
    assert.equal(row.token_cache_read, 70);
    assert.equal(row.reviewer_model, 'gpt-6-sol');
    assert.equal(JSON.parse(row.metadata_json).tokenUsageState, 'partial');
  } finally {
    db.close();
  }
});

test('computeFollowUpJobStoppedState applies the same stop defaults as markFollowUpJobStopped', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation',
    ...makeJobInput(rootDir),
    maxRemediationRounds: undefined,
  });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });
  const currentJob = readFollowUpJob(claimed.jobPath);
  const projected = computeFollowUpJobStoppedState({
    currentJob,
    stoppedAt: '2026-04-21T10:05:00.000Z',
    stopCode: 'stale-heartbeat',
    sourceStatus: 'in_progress',
    stopReason: 'cap reached',
  });
  const stopped = markFollowUpJobStopped({
    rootDir,
    jobPath: claimed.jobPath,
    stoppedAt: '2026-04-21T10:05:00.000Z',
    stopCode: 'stale-heartbeat',
    sourceStatus: 'in_progress',
    stopReason: 'cap reached',
  });

  assert.deepEqual(projected.remediationPlan.stop, stopped.job.remediationPlan.stop);
  assert.equal(projected.remediationPlan.stop.maxRounds, DEFAULT_MAX_REMEDIATION_ROUNDS);
});

test('requeueFollowUpJobForNextRound accepts stopped:round-budget-exhausted jobs after a budget bump', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation',
    ...makeJobInput(rootDir),
    maxRemediationRounds: 1,
  });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });
  const stopped = markFollowUpJobStopped({
    rootDir,
    jobPath: claimed.jobPath,
    stoppedAt: '2026-04-21T10:05:00.000Z',
    stopCode: 'round-budget-exhausted',
    sourceStatus: 'in_progress',
    stopReason: 'risk-budget reached',
  });
  const job = readFollowUpJob(stopped.jobPath);
  job.remediationPlan.maxRounds = 2;
  writeFollowUpJob(stopped.jobPath, job);

  const requeued = requeueFollowUpJobForNextRound({
    rootDir,
    jobPath: stopped.jobPath,
    requestedAt: '2026-04-21T10:06:00.000Z',
    requestedBy: 'operator',
    reason: 'Operator approved another pass.',
  });

  assert.equal(requeued.job.status, 'pending');
});

test('requeueFollowUpJobForNextRound rejects stopped:abandoned jobs', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation', ...makeJobInput(rootDir) });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });
  const stopped = markFollowUpJobStopped({
    rootDir,
    jobPath: claimed.jobPath,
    stoppedAt: '2026-04-21T10:05:00.000Z',
    stopCode: 'abandoned',
    sourceStatus: 'in_progress',
    stopReason: 'manual abandonment',
  });

  const job = readFollowUpJob(stopped.jobPath);
  job.remediationPlan.maxRounds = 2;
  writeFollowUpJob(stopped.jobPath, job);

  assert.throws(
    () => requeueFollowUpJobForNextRound({
      rootDir,
      jobPath: stopped.jobPath,
      requestedAt: '2026-04-21T10:06:00.000Z',
    }),
    /stopped:abandoned/
  );
});

test('requeueInProgressFollowUpJobForRetry retains the active round so re-claim reuses it without duplicates', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation',
    ...makeJobInput(rootDir),
    maxRemediationRounds: 2,
  });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });
  writeFollowUpJob(claimed.jobPath, {
    ...claimed.job,
    remediationPlan: {
      ...claimed.job.remediationPlan,
      stop: { code: 'stale-stop', reason: 'legacy stop metadata' },
      stopReason: 'legacy stop metadata',
    },
  });
  const requeued = requeueInProgressFollowUpJobForRetry({
    rootDir,
    jobPath: claimed.jobPath,
    requeuedAt: '2026-04-21T10:05:00.000Z',
    retryReason: 'Transient HQ remediation dispatch failure: memory pressure',
    remediationWorker: { dispatchMode: 'hq', launchRequestId: 'lrq_retry_round' },
    retryMetadata: { code: 'hq-dispatch-transient' },
  });

  assert.equal(requeued.job.status, 'pending');
  assert.equal(requeued.job.remediationPlan.currentRound, 0);
  assert.equal(requeued.job.remediationPlan.rounds.length, 1);
  assert.equal(requeued.job.remediationPlan.stop, null);
  assert.equal(requeued.job.remediationPlan.stopReason, null);
  assert.equal(requeued.job.remediationPlan.transientRetries, 1);
  assert.equal(requeued.job.remediationPlan.retryHistory.length, 1);
  assert.equal(requeued.job.remediationPlan.retryHistory[0].round, 1);
  assert.equal(requeued.job.remediationPlan.retryHistory[0].transientRetry, 1);

  const reclaimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:10:00.000Z' });
  assert.equal(reclaimed.job.remediationPlan.currentRound, 1);
  assert.deepEqual(
    reclaimed.job.remediationPlan.rounds.map((round) => round.round),
    [1]
  );

  const completed = markFollowUpJobCompleted({
    rootDir,
    jobPath: reclaimed.jobPath,
    finishedAt: '2026-04-21T10:12:00.000Z',
    completionPreview: 'Retry landed cleanly.',
  });
  assert.equal(completed.job.remediationPlan.rounds[0].state, 'completed');
  assert.equal(completed.job.remediationPlan.rounds[0].completion.preview, 'Retry landed cleanly.');
  assert.equal(completed.job.remediationPlan.retryHistory[0].retryReason, 'Transient HQ remediation dispatch failure: memory pressure');
});

test('retry closes the cancelled remediation pass with its cause before log replacement', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'remwaste-pass-'));
  createFollowUpJob({ branch: 'fixture/remediation', ...makeJobInput(rootDir), maxRemediationRounds: 2 });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });
  const spawned = markFollowUpJobSpawned({
    rootDir,
    jobPath: claimed.jobPath,
    spawnedAt: '2026-04-21T10:01:00.000Z',
    worker: { model: 'codex', state: 'spawned', processId: 99123, workspaceDir: path.join(rootDir, 'workspace') },
  });
  requeueInProgressFollowUpJobForRetry({
    rootDir, jobPath: spawned.jobPath, requeuedAt: '2026-04-21T10:05:00.000Z',
    allowDirectWorkerRetry: true, retryMetadata: { code: 'worker-killed-resume' },
  });
  const db = new Database(path.join(rootDir, 'data', 'reviews.db'), { readonly: true });
  try {
    const pass = db.prepare("SELECT status, ended_at, metadata_json FROM reviewer_passes WHERE pass_kind = 'remediation'").get();
    assert.equal(pass.status, 'cancelled');
    assert.equal(pass.ended_at, '2026-04-21T10:05:00.000Z');
    assert.equal(JSON.parse(pass.metadata_json).failureClass, 'worker-killed-resume');
  } finally {
    db.close();
  }
  const reclaimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:10:00.000Z' });
  assert.equal(reclaimed.job.remediationPlan.currentRound, 1);
  const resumed = markFollowUpJobSpawned({
    rootDir, jobPath: reclaimed.jobPath, spawnedAt: '2026-04-21T10:11:00.000Z',
    worker: { model: 'codex', state: 'spawned', processId: 99124, workspaceDir: path.join(rootDir, 'workspace') },
  });
  assert.equal(resumed.job.remediationWorker.passAttemptNumber, 2);
  const after = new Database(path.join(rootDir, 'data', 'reviews.db'), { readonly: true });
  try {
    assert.deepEqual(after.prepare("SELECT attempt_number, status FROM reviewer_passes WHERE pass_kind='remediation' ORDER BY attempt_number").all(), [
      { attempt_number: 1, status: 'cancelled' },
      { attempt_number: 2, status: 'running' },
    ]);
  } finally {
    after.close();
  }
});

test('claimNextFollowUpJob skips transiently requeued jobs until retryAfter elapses', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation', ...makeJobInput(rootDir) });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });
  requeueInProgressFollowUpJobForRetry({
    rootDir,
    jobPath: claimed.jobPath,
    requeuedAt: '2026-04-21T10:05:00.000Z',
    retryReason: 'Transient HQ remediation dispatch failure: memory pressure',
    remediationWorker: { dispatchMode: 'hq', launchRequestId: 'lrq_retry_after' },
  });

  const skipped = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:06:00.000Z' });
  assert.equal(skipped, null);
  assert.equal(readdirSync(getFollowUpJobDir(rootDir, 'inProgress')).filter((name) => name.endsWith('.json')).length, 0);
  assert.equal(readdirSync(getFollowUpJobDir(rootDir, 'pending')).filter((name) => name.endsWith('.json')).length, 1);

  const reclaimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:10:00.000Z' });
  assert.equal(reclaimed?.job?.status, 'in_progress');
  assert.equal(reclaimed?.job?.remediationPlan?.currentRound, 1);
  assert.equal(reclaimed?.job?.remediationPlan?.retryAfter, null);
});

function createQuotaHeldPendingJob(rootDir, {
  requeuedAt = '2026-04-21T10:05:00.000Z',
  retryAfterOverride = '2026-04-25T10:05:00.000Z',
} = {}) {
  createFollowUpJob({ branch: 'fixture/remediation', ...makeJobInput(rootDir) });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });
  return requeueInProgressFollowUpJobForRetry({
    rootDir,
    jobPath: claimed.jobPath,
    requeuedAt,
    retryReason: 'Provider usage cap hit (codex harness); holding remediation.',
    retryAfterOverride,
    allowDirectWorkerRetry: true,
    remediationWorker: { dispatchMode: 'bare', processId: 8123 },
    retryMetadata: {
      code: 'quota-exhausted',
      harness: 'codex',
      resetAt: retryAfterOverride,
      source: 'provider-reported',
    },
  });
}

test('quota retry requeue clamps provider resets beyond the max unvalidated hold window', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const requeued = createQuotaHeldPendingJob(rootDir);

  assert.equal(
    requeued.job.remediationPlan.retryAfter,
    new Date(Date.parse('2026-04-21T10:05:00.000Z') + MAX_QUOTA_HOLD_WINDOW_MS).toISOString()
  );
});

test('claimNextFollowUpJob clears a quota hold when live quota revalidation reports available', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createQuotaHeldPendingJob(rootDir);
  const calls = [];

  const claimed = claimNextFollowUpJob({
    rootDir,
    claimedAt: '2026-04-21T10:06:00.000Z',
    quotaHoldRevalidator: (input) => {
      calls.push(input);
      return { available: true, source: 'test-live-quota', state: 'ok', checkedAt: '2026-04-21T10:06:00.000Z' };
    },
  });

  assert.equal(claimed?.job?.status, 'in_progress');
  assert.equal(claimed.job.remediationPlan.retryAfter, null);
  assert.equal(claimed.job.remediationPlan.quotaHoldRevalidatedClearedAt, '2026-04-21T10:06:00.000Z');
  assert.equal(claimed.job.remediationPlan.quotaHoldRevalidation.source, 'test-live-quota');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].harness, 'codex');
});

test('claimNextFollowUpJob ignores stale quota metadata when latest retry is transient', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const requeued = createQuotaHeldPendingJob(rootDir);
  const pending = readFollowUpJob(requeued.jobPath);
  writeFollowUpJob(requeued.jobPath, {
    ...pending,
    remediationPlan: {
      ...pending.remediationPlan,
      retryAfter: '2026-04-25T10:05:00.000Z',
      lastRetryMetadata: {
        code: 'quota-exhausted',
        harness: 'codex',
      },
      retryHistory: [
        ...(pending.remediationPlan.retryHistory || []),
        {
          round: 1,
          transientRetry: 2,
          requeuedAt: '2026-04-21T10:06:00.000Z',
          retryAfter: '2026-04-21T10:16:00.000Z',
          retryReason: 'Transient HQ remediation dispatch failure: network timeout',
          retryMetadata: {
            code: 'transient-dispatch-error',
          },
          worker: { dispatchMode: 'hq', launchRequestId: 'lrq_transient' },
        },
      ],
    },
  });
  let calls = 0;

  const claimed = claimNextFollowUpJob({
    rootDir,
    claimedAt: '2026-04-21T10:07:00.000Z',
    quotaHoldRevalidator: () => {
      calls += 1;
      return { available: true, source: 'test-live-quota', state: 'ok' };
    },
  });

  assert.equal(claimed, null);
  assert.equal(calls, 0);
  const stillPending = readFollowUpJob(requeued.jobPath);
  assert.equal(stillPending.remediationPlan.quotaHoldRevalidatedClearedAt, undefined);
});

test('claimNextFollowUpJob keeps a quota hold when live quota revalidation reports exhausted', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createQuotaHeldPendingJob(rootDir);

  const claimed = claimNextFollowUpJob({
    rootDir,
    claimedAt: '2026-04-21T10:06:00.000Z',
    quotaHoldRevalidator: () => ({ available: false, source: 'test-live-quota', state: 'exhausted' }),
  });

  assert.equal(claimed, null);
  assert.equal(readdirSync(getFollowUpJobDir(rootDir, 'inProgress')).filter((name) => name.endsWith('.json')).length, 0);
  assert.equal(readdirSync(getFollowUpJobDir(rootDir, 'pending')).filter((name) => name.endsWith('.json')).length, 1);
});

test('claimNextFollowUpJob keeps the clamped quota hold when live revalidation errors', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const requeued = createQuotaHeldPendingJob(rootDir);

  const claimed = claimNextFollowUpJob({
    rootDir,
    claimedAt: '2026-04-21T10:06:00.000Z',
    quotaHoldRevalidator: () => {
      throw new Error('quota status unavailable');
    },
  });

  assert.equal(claimed, null);
  const pending = readFollowUpJob(requeued.jobPath);
  assert.equal(
    pending.remediationPlan.retryAfter,
    new Date(Date.parse('2026-04-21T10:05:00.000Z') + MAX_QUOTA_HOLD_WINDOW_MS).toISOString()
  );
  assert.equal(pending.remediationPlan.quotaHoldRevalidatedErroredAt, '2026-04-21T10:06:00.000Z');
  assert.equal(pending.remediationPlan.quotaHoldRevalidationError, 'quota status unavailable');
});

test('claimNextFollowUpJob records cached quota revalidation error decisions', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  const requeued = createQuotaHeldPendingJob(rootDir);

  const claimed = claimNextFollowUpJob({
    rootDir,
    claimedAt: '2026-04-21T10:06:00.000Z',
    quotaHoldRevalidator: () => ({
      available: false,
      source: 'hq-fleet-quota-status',
      state: 'error',
      error: 'hq quota status unavailable',
    }),
  });

  assert.equal(claimed, null);
  const pending = readFollowUpJob(requeued.jobPath);
  assert.equal(
    pending.remediationPlan.retryAfter,
    new Date(Date.parse('2026-04-21T10:05:00.000Z') + MAX_QUOTA_HOLD_WINDOW_MS).toISOString()
  );
  assert.equal(pending.remediationPlan.quotaHoldRevalidatedErroredAt, '2026-04-21T10:06:00.000Z');
  assert.equal(pending.remediationPlan.quotaHoldRevalidationError, 'hq quota status unavailable');
});

test('requeueInProgressFollowUpJobForRetry rejects non-HQ remediation workers', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation', ...makeJobInput(rootDir) });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });

  assert.throws(
    () => requeueInProgressFollowUpJobForRetry({
      rootDir,
      jobPath: claimed.jobPath,
      requeuedAt: '2026-04-21T10:05:00.000Z',
      retryReason: 'Transient local failure should not use HQ retry semantics',
      remediationWorker: { dispatchMode: 'local', processId: 1234 },
    }),
    /only valid for HQ remediation workers/
  );
});

test('stopFollowUpJob moves a non-terminal job to stopped with operator-visible metadata', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'adversarial-review-'));
  createFollowUpJob({ branch: 'fixture/remediation', ...makeJobInput(rootDir) });
  const claimed = claimNextFollowUpJob({ rootDir, claimedAt: '2026-04-21T10:00:00.000Z' });

  const stopped = stopFollowUpJob({
    rootDir,
    jobPath: claimed.jobPath,
    requestedAt: '2026-04-21T10:01:00.000Z',
    requestedBy: 'paul',
    reason: 'Operator requested stop for manual handling.',
  });

  assert.match(stopped.jobPath, /data\/follow-up-jobs\/stopped\/.+\.json$/);
  assert.equal(stopped.job.status, 'stopped');
  assert.equal(stopped.job.remediationPlan.stop.code, 'operator-stop');
  assert.equal(stopped.job.remediationPlan.stop.stoppedBy.requestedBy, 'paul');
  assert.equal(stopped.job.remediationPlan.rounds[0].state, 'stopped');
  assert.equal(stopped.job.remediationPlan.rounds[0].stop.code, 'operator-stop');
});

// On 2026-09-27 the synchronous rmSync of each workspace (~4 min apiece on a
// loaded host) held `reap-workspaces` for 10-16 min per follow-up tick, so
// remediation slots freed mid-tick waited for the next consume. Removal now
// renames into a sibling trash directory and deletes it in the background.
test('reapTerminalFollowUpWorkspaces moves eligible workspaces to trash and removes them in the background', (t) => {
  const rootDir = makeTempRoot(t);
  const completedDir = getFollowUpJobDir(rootDir, 'completed');
  const workspaceRootDir = path.join(rootDir, 'hq', 'adversarial-review', 'follow-up-workspaces');
  mkdirSync(completedDir, { recursive: true });
  mkdirSync(workspaceRootDir, { recursive: true });
  const nowMs = Date.parse('2026-06-03T12:00:00.000Z');
  const jobId = 'laceyenterprises__agent-os-pr-1401-2026-06-01T10-00-00-000Z';
  writeFileSync(
    path.join(completedDir, `${jobId}.json`),
    `${JSON.stringify({
      ...buildFollowUpJob({
        repo: 'laceyenterprises/agent-os',
        prNumber: 1401,
        reviewerModel: 'codex',
        reviewBody: '## Summary\nCompleted job',
        reviewPostedAt: '2026-06-01T10:00:00.000Z',
        critical: false,
      }),
      jobId,
      status: 'completed',
      completedAt: '2026-06-02T10:00:00.000Z',
    }, null, 2)}\n`,
    'utf8'
  );
  const workspaceDir = path.join(workspaceRootDir, jobId);
  mkdirSync(path.join(workspaceDir, '.adversarial-follow-up'), { recursive: true });
  const launchedTrashDirs = [];

  const result = reapTerminalFollowUpWorkspaces({
    rootDir,
    workspaceRootDir,
    nowMs,
    ttlMs: 24 * 60 * 60 * 1000,
    launchTrashDeleterImpl: ({ trashDir }) => launchedTrashDirs.push(trashDir),
  });

  assert.equal(result.reaped, 1);
  assert.equal(existsSync(workspaceDir), false);
  assert.deepEqual(result.reapedPaths, [workspaceDir]);
  assert.deepEqual(launchedTrashDirs.map((target) => realpathSync(target)), [realpathSync(`${workspaceRootDir}.trash`)]);
  assert.equal(readdirSync(launchedTrashDirs[0]).some((entry) => entry.startsWith(`${jobId}-`)), true);
  assert.deepEqual(readdirSync(workspaceRootDir), []);
  const nextPass = reapTerminalFollowUpWorkspaces({
    rootDir,
    workspaceRootDir,
    nowMs,
    ttlMs: 24 * 60 * 60 * 1000,
    launchTrashDeleterImpl: () => {},
  });
  assert.equal(nextPass.scanned, 0);
  assert.equal(nextPass.missingTerminalJob, 0);
});

test('mount-root rename fallback moves the workspace to in-root trash without recursive deletion', (t) => {
  const rootDir = makeTempRoot(t);
  const completedDir = getFollowUpJobDir(rootDir, 'completed');
  const workspaceRootDir = path.join(rootDir, 'workspaces');
  mkdirSync(completedDir, { recursive: true });
  mkdirSync(workspaceRootDir, { recursive: true });
  const jobId = 'laceyenterprises__agent-os-pr-1402-2026-06-01T10-00-00-000Z';
  writeFileSync(path.join(completedDir, `${jobId}.json`), JSON.stringify({
    ...buildFollowUpJob({ repo: 'laceyenterprises/agent-os', prNumber: 1402,
      reviewerModel: 'codex', reviewBody: 'Done', reviewPostedAt: '2026-06-01T10:00:00.000Z', critical: false }),
    jobId, status: 'completed', completedAt: '2026-06-02T10:00:00.000Z',
  }));
  const workspaceDir = path.join(workspaceRootDir, jobId);
  mkdirSync(workspaceDir);
  const launched = [];
  const errors = [];
  const result = reapTerminalFollowUpWorkspaces({
    rootDir, workspaceRootDir, nowMs: Date.parse('2026-06-03T12:00:00.000Z'),
    ttlMs: 24 * 60 * 60 * 1000,
    renameSyncImpl: (source, destination) => {
      if (path.basename(path.dirname(destination)) === 'workspaces.trash') {
        const err = new Error('mount boundary'); err.code = 'EXDEV'; throw err;
      }
      renameSync(source, destination);
    },
    launchTrashDeleterImpl: ({ trashDir }) => launched.push(trashDir),
    logErrorImpl: (message) => errors.push(message),
  });
  assert.equal(result.reaped, 1);
  assert.equal(existsSync(workspaceDir), false);
  assert.ok(readdirSync(path.join(workspaceRootDir, '.reap-trash')).some((entry) => entry.startsWith(jobId)));
  assert.ok(launched.includes(path.join(workspaceRootDir, '.reap-trash')));
  assert.match(errors.join('\n'), /in-root trash.*EXDEV/);
});

test('sibling trash creation failure falls back to in-root trash', (t) => {
  const rootDir = makeTempRoot(t);
  const completedDir = getFollowUpJobDir(rootDir, 'completed');
  const workspaceRootDir = path.join(rootDir, 'workspaces');
  mkdirSync(completedDir, { recursive: true });
  mkdirSync(workspaceRootDir);
  const jobId = 'laceyenterprises__agent-os-pr-1403-2026-06-01T10-00-00-000Z';
  writeFileSync(path.join(completedDir, `${jobId}.json`), JSON.stringify({
    ...buildFollowUpJob({ repo: 'laceyenterprises/agent-os', prNumber: 1403,
      reviewerModel: 'codex', reviewBody: 'Done', reviewPostedAt: '2026-06-01T10:00:00.000Z', critical: false }),
    jobId, status: 'completed', completedAt: '2026-06-02T10:00:00.000Z',
  }));
  mkdirSync(path.join(workspaceRootDir, jobId));
  writeFileSync(`${realpathSync(workspaceRootDir)}.trash`, 'blocks sibling mkdir');
  const launched = [];
  const errors = [];
  const result = reapTerminalFollowUpWorkspaces({
    rootDir, workspaceRootDir, nowMs: Date.parse('2026-06-03T12:00:00.000Z'),
    ttlMs: 24 * 60 * 60 * 1000,
    launchTrashDeleterImpl: ({ trashDir }) => launched.push(trashDir),
    logErrorImpl: (message) => errors.push(message),
  });
  assert.equal(result.reaped, 1);
  assert.equal(existsSync(path.join(workspaceRootDir, jobId)), false);
  assert.ok(readdirSync(path.join(workspaceRootDir, '.reap-trash')).some((entry) => entry.startsWith(jobId)));
  assert.ok(launched.includes(path.join(workspaceRootDir, '.reap-trash')));
  assert.match(errors.join('\n'), /in-root trash.*EEXIST/);
});

test('reapTerminalFollowUpWorkspaces reports permission errors and preserves a workspace if both rename targets refuse', (t) => {
  for (const code of ['EACCES', 'EPERM', 'EXDEV']) {
    const rootDir = makeTempRoot(t);
    const completedDir = getFollowUpJobDir(rootDir, 'completed');
    const workspaceRootDir = path.join(rootDir, 'follow-up-workspaces');
    const jobId = `laceyenterprises__agent-os-pr-1402-${code}`;
    mkdirSync(completedDir, { recursive: true });
    mkdirSync(path.join(workspaceRootDir, jobId), { recursive: true });
    writeFollowUpJob(path.join(completedDir, `${jobId}.json`), {
      ...buildFollowUpJob({
        repo: 'laceyenterprises/agent-os',
        prNumber: 1402,
        reviewerModel: 'codex',
        reviewBody: '## Summary\nCompleted job',
        reviewPostedAt: '2026-06-01T10:00:00.000Z',
        critical: false,
      }),
      jobId,
      status: 'completed',
      completedAt: '2026-06-02T10:00:00.000Z',
    });
    const errors = [];
    const result = reapTerminalFollowUpWorkspaces({
      rootDir,
      workspaceRootDir,
      nowMs: Date.parse('2026-06-03T12:00:00.000Z'),
      ttlMs: 24 * 60 * 60 * 1000,
      renameSyncImpl: () => { throw Object.assign(new Error('permission denied'), { code }); },
      launchTrashDeleterImpl: () => {},
      logErrorImpl: (message) => errors.push(message),
    });

    assert.equal(result.reaped, 0, code);
    assert.equal(result.errors, 1, code);
    assert.equal(existsSync(path.join(workspaceRootDir, jobId)), true, code);
    assert.equal(result.anomalyPaths.length, code === 'EXDEV' ? 0 : 1, code);
    assert.equal(errors.length, code === 'EXDEV' ? 2 : 1, code);
    if (code === 'EXDEV') assert.match(errors[0], /in-root trash.*EXDEV/);
  }
});

test('reapTerminalFollowUpWorkspaces defers removals once its wall-clock budget is spent', (t) => {
  const rootDir = makeTempRoot(t);
  const completedDir = getFollowUpJobDir(rootDir, 'completed');
  const workspaceRootDir = path.join(rootDir, 'hq', 'adversarial-review', 'follow-up-workspaces');
  mkdirSync(completedDir, { recursive: true });
  mkdirSync(workspaceRootDir, { recursive: true });
  const nowMs = Date.parse('2026-06-03T12:00:00.000Z');
  for (const n of [1411, 1412, 1413]) {
    const jobId = `laceyenterprises__agent-os-pr-${n}-2026-06-01T10-00-00-000Z`;
    writeFileSync(
      path.join(completedDir, `${jobId}.json`),
      `${JSON.stringify({
        ...buildFollowUpJob({
          repo: 'laceyenterprises/agent-os',
          prNumber: n,
          reviewerModel: 'codex',
          reviewBody: '## Summary\nCompleted job',
          reviewPostedAt: '2026-06-01T10:00:00.000Z',
          critical: false,
        }),
        jobId,
        status: 'completed',
        completedAt: '2026-06-02T10:00:00.000Z',
      }, null, 2)}\n`,
      'utf8'
    );
    mkdirSync(path.join(workspaceRootDir, jobId), { recursive: true });
  }
  let clock = 0;
  const result = reapTerminalFollowUpWorkspaces({
    rootDir,
    workspaceRootDir,
    nowMs,
    ttlMs: 24 * 60 * 60 * 1000,
    budgetMs: 1000,
    // Each removal advances the clock past the budget.
    clockImpl: () => clock,
    launchTrashDeleterImpl: () => {},
    renameSyncImpl: (from, to) => {
      clock += 5000;
      renameSync(from, to);
    },
    removeInBackgroundImpl: () => {},
  });

  assert.equal(result.reaped, 1);
  assert.equal(result.deferredForBudget, 2);
  assert.equal(readdirSync(workspaceRootDir).filter((entry) => entry !== '.reap-trash').length, 2);
});

test('reapTerminalFollowUpWorkspaces relaunches the deleter for pending trash', (t) => {
  const rootDir = makeTempRoot(t);
  const workspaceRootDir = path.join(rootDir, 'hq', 'adversarial-review', 'follow-up-workspaces');
  mkdirSync(workspaceRootDir, { recursive: true });
  const trashDir = `${workspaceRootDir}.trash`;
  mkdirSync(path.join(trashDir, 'pending'), { recursive: true });
  const backgroundCalls = [];

  reapTerminalFollowUpWorkspaces({
    rootDir,
    workspaceRootDir,
    launchTrashDeleterImpl: ({ trashDir: target }) => backgroundCalls.push(target),
  });

  assert.deepEqual(backgroundCalls.map((target) => realpathSync(target)), [realpathSync(trashDir)]);
});

test('workspace retention removes terminal jobs after 72 hours and preserves active duplicates', (t) => {
  const rootDir = makeTempRoot(t);
  const workspaceRootDir = path.join(rootDir, 'workspaces');
  const nowMs = Date.now();
  for (const jobId of ['expired', 'active', 'recent']) {
    mkdirSync(path.join(workspaceRootDir, jobId), { recursive: true });
    const dir = getFollowUpJobDir(rootDir, 'completed');
    mkdirSync(dir, { recursive: true });
    writeFollowUpJob(path.join(dir, `${jobId}.json`), {
      jobId, status: 'completed', completedAt: new Date(nowMs - (jobId === 'recent' ? 48 : 96) * 3600000).toISOString(),
    });
  }
  const activeDir = getFollowUpJobDir(rootDir, 'inProgress');
  mkdirSync(activeDir, { recursive: true });
  writeFollowUpJob(path.join(activeDir, 'active.json'), { jobId: 'active', status: 'in-progress' });
  mkdirSync(path.join(workspaceRootDir, 'expired.resume-backup-123-456'));
  mkdirSync(path.join(workspaceRootDir, 'active.resume-backup-123-456'));
  const result = reapTerminalFollowUpWorkspaces({
    rootDir, workspaceRootDir, nowMs, ttlMs: 72 * 3600000,
    rmSyncImpl: (target, options) => rmSync(target, options),
  });
  assert.equal(result.reaped, 2);
  assert.equal(existsSync(path.join(workspaceRootDir, 'expired.resume-backup-123-456')), false);
  assert.equal(existsSync(path.join(workspaceRootDir, 'active.resume-backup-123-456')), true);
  assert.equal(existsSync(path.join(workspaceRootDir, 'expired')), false);
  assert.equal(existsSync(path.join(workspaceRootDir, 'active')), true);
  assert.equal(existsSync(path.join(workspaceRootDir, 'recent')), true);
});

for (const scenario of [
  { name: 'successful exit without merge evidence', status: 'succeeded', claimed: false },
  { name: 'open success after settle delay', status: 'succeeded', liveState: 'OPEN', age: 61, claimed: true, outcome: 'failed-without-merge' },
  { name: 'open success before settle delay', status: 'succeeded', liveState: 'OPEN', age: 59, claimed: false },
  { name: 'open rekeyed success after settle delay', status: 'succeeded', liveState: 'OPEN', age: 61, rekeyed: true, claimed: true, outcome: 'superseded' },
  { name: 'successful exit with unreadable merge evidence', status: 'succeeded', mergeUnreadable: true, claimed: false },
  { name: 'successful rekeyed exit without merge evidence', status: 'succeeded', rekeyed: true, claimed: false },
  { name: 'failed run', status: 'failed', claimed: true, outcome: 'failed-without-merge' },
  { name: 'terminal rekeyed run', status: 'failed', rekeyed: true, claimed: true, outcome: 'superseded' },
  { name: 'running run', status: 'running', claimed: false },
  { name: 'starting run', status: 'starting', claimed: false },
  { name: 'ledger exception', error: new Error('synthetic read failure'), claimed: false },
  { name: 'ledger timeout', error: Object.assign(new Error('synthetic timeout'), { code: 'ETIMEDOUT' }), claimed: false },
  { name: 'unreadable ledger', unreadable: true, claimed: false },
  { name: 'pending lease', pending: true, claimed: false },
  { name: 'terminal merged run', status: 'succeeded', merged: true, claimed: true, outcome: 'succeeded' },
  { name: 'terminal rekeyed merged run', status: 'succeeded', rekeyed: true, merged: true, claimed: true, outcome: 'succeeded' },
  { name: 'old success with unreadable PR evidence', status: 'succeeded', old: true, claimed: false },
  { name: 'old open success after settle delay', status: 'succeeded', old: true, liveState: 'OPEN', age: 61, claimed: true, outcome: 'failed-without-merge' },
  { name: 'old failed run', status: 'failed', old: true, claimed: true, outcome: 'failed-without-merge' },
  { name: 'old running lease with no terminal report', status: 'running', old: true, claimed: false },
]) {
  test(`CLOSERLEASE-01: follow-up claims with ${scenario.name}`, t => {
    const rootDir = makeTempRoot(t);
    const created = createFollowUpJob({ branch: 'fixture/remediation', ...makeJobInput(rootDir), repo: 'example/repo', prNumber: 42 });
    const job = readFollowUpJob(created.jobPath);
    const identity = { rootDir, repo: job.repo, prNumber: job.prNumber, headSha: 'a'.repeat(40) };
    const now = '2026-04-21T10:00:00.000Z';
    const acquiredAt = scenario.old ? '2026-04-21T09:00:00.000Z' : '2026-04-21T09:59:00.000Z';
    acquireAmaCloserLease({ ...identity, now: acquiredAt, host: 'synthetic', watcherPid: 123 });
    if (!scenario.pending) {
      updateAmaCloserLease({ ...identity, status: 'dispatched', lrqId: 'lrq_synthetic', now: acquiredAt });
      updateAmaCloserDispatchRecord(rootDir, identity, () => ({
        repo: job.repo, prNumber: job.prNumber, headSha: identity.headSha,
        state: 'dispatched', launchRequestId: 'lrq_synthetic',
        lastObservedStatus: 'running', dispatchedAt: acquiredAt, lastObservedAt: acquiredAt,
      }));
    }
    if (scenario.rekeyed) {
      rekeyAmaCloserLease({ ...identity, fromHeadSha: identity.headSha,
        toHeadSha: 'b'.repeat(40), now });
      identity.headSha = 'b'.repeat(40);
    }
    let reads = 0;
    let prReads = 0;
    const logs = [];
    const delayedPendingPaths = new Set();
    const claimed = claimNextFollowUpJob({ rootDir, claimedAt: now, delayedPendingPaths,
      closerReconciliationOptions: {
        readPullRequestStateImpl: () => { prReads++; return scenario.liveState ? { state: scenario.liveState } : null; },
        hqRoot: rootDir,
        readLaunchRequestStatusImpl: ({ launchRequestId }) => {
          reads++;
          assert.equal(launchRequestId, 'lrq_synthetic');
          if (scenario.error) throw scenario.error;
          return scenario.unreadable ? { ok: false, reason: 'ledger-read-failed' }
            : { ok: true, row: { status: scenario.status, terminal_at: scenario.age === undefined ? undefined
              : new Date(Date.parse(now) - scenario.age * 1000).toISOString() } };
        },
        readBuildCompletionSignalForPrImpl: args => {
          assert.equal(args.headSha, undefined, 'merged signals are scoped to PRs, not lease heads');
          return scenario.merged
            ? { ok: true, row: { head_sha: identity.headSha } }
            : { ok: false, reason: scenario.mergeUnreadable ? 'ledger-read-failed' : 'missing-build-completion-signal' };
        },
        readBuildCompletionProducerEvidenceImpl: () => ({ ok: false }),
        logger: { info: line => logs.push(JSON.parse(line)) },
      },
    });
    assert.equal(Boolean(claimed), scenario.claimed);
    if (!scenario.claimed) {
      assert.equal(delayedPendingPaths.has(created.jobPath), true);
      assert.equal(claimNextFollowUpJob({ rootDir, claimedAt: now, delayedPendingPaths,
        closerReconciliationOptions: { readLaunchRequestStatusImpl: () => { reads++; throw new Error('duplicate probe'); } },
      }), null);
    }
    assert.equal(reads, scenario.pending ? 0 : 1);
    assert.equal(prReads, scenario.status === 'succeeded' && !scenario.merged ? 1 : 0);
    const lease = readAmaCloserLease(rootDir, identity);
    if (scenario.outcome === 'superseded') {
      assert.equal(lease, null, 'supersession releases the matching rekeyed lease');
      const record = readAmaCloserDispatchRecord(rootDir, { ...identity, headSha: 'a'.repeat(40) });
      assert.equal(record.state, 'launch-terminal');
      assert.equal(record.outcome, 'superseded', 'the original dispatch retains the terminal outcome');
    } else {
      assert.equal(lease.status, scenario.outcome ? 'terminal' : scenario.pending ? 'pending' : 'dispatched');
      assert.equal(lease.terminalOutcome, scenario.outcome || null);
    }
    assert.equal(logs.length, scenario.outcome ? 1 : 0);
    if (scenario.outcome) assert.equal(logs[0].terminalOutcome, scenario.outcome);
  });
}

test('REMLINK-01 retry retains the spawned round and its publish evidence', async (t) => {
  const { mkdtempSync, mkdirSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { requeueInProgressFollowUpJobForRetry, writeFollowUpJob, getFollowUpJobDir } = await import('../src/follow-up-jobs.mjs');
  const rootDir = mkdtempSync(join(tmpdir(), 'remlink-retry-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const dir = getFollowUpJobDir(rootDir, 'inProgress');
  mkdirSync(dir, { recursive: true });
  const jobPath = join(dir, 'synthetic-job.json');
  const spawnedAt = '2026-01-01T00:00:00.000Z';
  writeFollowUpJob(jobPath, { ...buildFollowUpJob({ repo: 'fixture/repo', prNumber: 1, reviewerModel: 'codex', reviewBody: 'Synthetic finding', critical: true }), jobId: 'synthetic-job', repo: 'fixture/repo', prNumber: 1, status: 'in_progress',
    remediationWorker: { state: 'spawned', spawnedAt },
    remediationPlan: { currentRound: 1, maxRounds: 2, rounds: [{ round: '1', state: 'spawned', spawnedAt,
      startHeadSha: 'a'.repeat(40), publishedHeadSha: 'b'.repeat(40) }] } });
  const result = requeueInProgressFollowUpJobForRetry({ rootDir, jobPath, allowDirectWorkerRetry: true,
    requeuedAt: '2026-01-01T00:24:00.000Z', retryReason: 'synthetic retry' });
  assert.equal(result.job.remediationPlan.rounds[0].spawnedAt, spawnedAt);
  assert.equal(result.job.remediationPlan.rounds[0].publishedHeadSha, 'b'.repeat(40));
  assert.equal(result.job.remediationPlan.rounds[0].worker.spawnedAt, spawnedAt);
});
