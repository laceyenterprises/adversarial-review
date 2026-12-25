import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { ensureReviewStateSchema, openReviewStateDb } from '../src/review-state.mjs';
import { appendAmaAuditAttempt } from '../src/ama/audit.mjs';
import { guardRereviewCiBeforeReviewer } from '../src/reviewer-ci-admission.mjs';
import { pageOverduePendingReviews } from '../src/reviewer-pass-reaper.mjs';
import {
  derivePrTtmTimeline,
  evaluateTtmFromDb,
  recordTtmRereviewCiAdmission,
  runTtmTrackerTick,
} from '../src/ttm-tracker.mjs';

const REPO = 'laceyenterprises/agent-os';
const NOW = '2026-08-09T18:00:00.000Z';
const REVIEWED_HEAD = 'a'.repeat(40);
const NEW_HEAD = 'b'.repeat(40);
const CLEAN_REVIEW_BODY = `## Adversarial Review

## Summary
Synthetic clean review.

## Blocking issues
- None.

## Non-blocking issues
- None.

## Verdict
Comment only
`;

function tempRoot() {
  return mkdtempSync(path.join(tmpdir(), 'ttm-tracker-'));
}

function openDb(rootDir) {
  const db = openReviewStateDb(rootDir);
  ensureReviewStateSchema(db);
  return db;
}

function countFlagEventSelects(db) {
  const counts = { flagEventSelects: 0 };
  return {
    counts,
    db: new Proxy(db, {
      get(target, property, receiver) {
        if (property === 'prepare') {
          return (sql) => {
            if (
              typeof sql === 'string'
              && /FROM\s+ttm_flag_events/i.test(sql)
              && /^\s*SELECT\b/i.test(sql)
            ) {
              counts.flagEventSelects += 1;
            }
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }),
  };
}

function countBulkReviewBodySelects(db) {
  const counts = { bulkBodySelects: 0, scalarBodySelects: 0 };
  return {
    counts,
    db: new Proxy(db, {
      get(target, property, receiver) {
        if (property === 'prepare') {
          return (sql) => {
            if (
              typeof sql === 'string'
              && /^\s*SELECT\b/i.test(sql)
              && /\bbody_md\b/i.test(sql)
              && /FROM\s+reviewer_passes/i.test(sql)
            ) {
              if (/WHERE\s+repo\s+=\s+\?/i.test(sql)) {
                counts.scalarBodySelects += 1;
              } else {
                counts.bulkBodySelects += 1;
              }
            }
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }),
  };
}

function insertReviewRow(db, overrides = {}) {
  db.prepare(
    `INSERT INTO reviewed_prs
       (repo, pr_number, reviewed_at, reviewer, pr_state, merged_at, closed_at,
        review_status, posted_at, revision_ref)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    overrides.repo || REPO,
    overrides.prNumber,
    overrides.reviewedAt,
    overrides.reviewer || 'codex',
    overrides.prState || 'open',
    overrides.mergedAt ?? null,
    overrides.closedAt ?? null,
    overrides.reviewStatus || 'posted',
    overrides.postedAt ?? null,
    overrides.headSha ?? REVIEWED_HEAD,
  );
}

function insertPass(db, overrides = {}) {
  db.prepare(
    `INSERT INTO reviewer_passes
       (repo, pr_number, attempt_number, reviewer_class, reviewer_model,
        pass_kind, started_at, ended_at, status, verdict, body_md, metadata_json, head_sha)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    overrides.repo || REPO,
    overrides.prNumber,
    overrides.attemptNumber ?? 1,
    overrides.reviewerClass || 'codex',
    overrides.reviewerModel || 'gpt-5',
    overrides.passKind || (overrides.attemptNumber > 1 ? 'rereview' : 'first-pass'),
    overrides.startedAt,
    overrides.endedAt,
    overrides.status || 'completed',
    overrides.verdict ?? 'comment-only',
    overrides.bodyMd !== undefined ? overrides.bodyMd : CLEAN_REVIEW_BODY,
    JSON.stringify(overrides.metadata || {}),
    overrides.headSha ?? REVIEWED_HEAD,
  );
}

test('TTM timeline aggregation does not bulk-select historical review bodies', () => {
  const rootDir = tempRoot();
  const rawDb = openDb(rootDir);
  const { db, counts } = countBulkReviewBodySelects(rawDb);
  try {
    insertReviewRow(rawDb, {
      prNumber: 33,
      reviewedAt: '2026-08-09T17:30:00.000Z',
      postedAt: '2026-08-09T17:35:00.000Z',
    });
    insertPass(rawDb, {
      prNumber: 33,
      startedAt: '2026-08-09T17:31:00.000Z',
      endedAt: '2026-08-09T17:35:00.000Z',
    });

    const result = evaluateTtmFromDb(db, {
      now: () => new Date(NOW),
      config: { baseBudgetMinutes: 120, perRoundBudgetMinutes: 10, terminalUnmergedMinutes: 10 },
    });

    assert.equal(counts.bulkBodySelects, 0);
    assert.equal(counts.scalarBodySelects, 1);
    assert.ok(result.flags.some((flag) => flag.prNumber === 33 && flag.flagKind === 'terminal_but_unmerged'));
  } finally {
    rawDb.close();
  }
});

test('terminal stall gives live ownership a bounded grace period and reports the evidence', () => {
  const db = openDb(tempRoot());
  const evaluate = (now, readOwnerEvidence, config) => evaluateTtmFromDb(db, {
    now, readOwnerEvidence, config,
  }).flags.find(flag => flag.flagKind === 'terminal_but_unmerged');
  const liveCloser = () => ({ closers: [{ live: true }] });
  try {
    insertReviewRow(db, { prNumber: 34, reviewedAt: '2026-08-09T17:00:00Z' });
    insertPass(db, { prNumber: 34, startedAt: '2026-08-09T17:01:00Z', endedAt: '2026-08-09T17:05:00Z' });
    const after11 = '2026-08-09T17:16:00Z';
    const unowned = evaluate(after11, () => ({}));
    assert.equal(unowned.details.ownership.owner, null);
    assert.equal(unowned.details.terminalUnmergedThresholdMinutes, 10);
    const closureWait = evaluate(after11, () => ({ closureCiWait: { reason: 'wait-for-CI checks-pending' } }));
    assert.equal(closureWait.details.ownership.owner, 'closure-wait');
    assert.equal(closureWait.details.terminalUnmergedThresholdMinutes, 10);
    assert.equal(evaluate(after11, liveCloser), undefined);
    assert.equal(evaluate('2026-08-09T18:05:00Z', liveCloser), undefined);
    const owned = evaluate('2026-08-09T18:06:00Z', liveCloser);
    assert.equal(owned.terminalUnmergedMinutes, 61);
    assert.equal(owned.details.terminalUnmergedThresholdMinutes, 60);
    const slowLane = { terminalUnmergedMinutes: 90 };
    assert.equal(evaluate('2026-08-09T18:06:00Z', liveCloser, slowLane), undefined);
    assert.equal(evaluate('2026-08-09T18:36:00Z', liveCloser, slowLane).details.terminalUnmergedThresholdMinutes, 90);
    assert.deepEqual(owned.details.ownership, {
      owner: 'live-closer', reason: 'non-terminal closer or remediator',
    });
    const unreadable = evaluate(after11, () => { throw new Error('fixture unreadable'); });
    assert.deepEqual(unreadable.details.ownership, {
      owner: null, reason: 'ownership evidence unreadable: Error',
    });
    assert.equal(unreadable.details.terminalUnmergedThresholdMinutes, 10);
  } finally { db.close(); }
});

test('a requested re-review gets bounded time for current-head CI before its progress clock starts', async () => {
  const rootDir = tempRoot();
  const db = openDb(rootDir);
  const repo = 'example/search';
  const prNumber = 200;
  const headSha = 'de57f7c9b9f9f0a3cbced2be2d2b34d325ba35dc';
  const requestedAt = '2026-12-22T12:43:32Z';
  const evaluate = now => evaluateTtmFromDb(db, { now }).flags
    .find(flag => flag.flagKind === 'rereview_unanswered');
  const observe = (admission, observedAt) => recordTtmRereviewCiAdmission(db, {
    repo, prNumber, headSha, requestedAt, admission, observedAt,
  });
  const assertNoAdmissionPage = async now => {
    const pages = [];
    await pageOverduePendingReviews({
      db, rootDir, repos: [repo], now: Date.parse(now), readLivePr: async () => null,
      deliverAlert: async (...args) => pages.push(args), log: { warn: assert.fail },
    });
    assert.deepEqual(pages, []);
  };
  try {
    insertReviewRow(db, { repo, prNumber, headSha, reviewedAt: '2026-12-22T11:00:00Z', reviewStatus: 'pending' });
    db.prepare('UPDATE reviewed_prs SET rereview_requested_at = ?').run(requestedAt);
    const admission = await guardRereviewCiBeforeReviewer({
      repo, prNumber, reviewerHeadSha: headSha, passKind: 'rereview', log: {},
      inspectCiImpl: async () => ({ state: 'pending', headSha, pendingChecks: ['Standalone'] }),
    });
    assert.equal(admission.reason, 'ci-settlement-pending');
    const infrastructure = { proceed: false, reason: 'ci-infrastructure' };
    observe(infrastructure, '2026-12-22T12:44:00Z');
    assert.equal(evaluate('2026-12-22T13:14:08Z'), undefined);
    await assertNoAdmissionPage('2026-12-22T13:14:08Z');
    observe(admission, '2026-12-22T13:15:00Z');
    observe({ proceed: false, reason: 'ci-settlement-unknown' }, '2026-12-22T13:40:00Z');
    observe(infrastructure, '2026-12-22T13:44:00Z');
    assert.match(evaluate('2026-12-22T13:45:00Z').details.stallReason, /waiting on current-head CI for 61 minutes/);

    observe({ proceed: true, reason: 'ci-green' }, '2026-12-22T13:46:00Z');
    observe({ proceed: false, reason: 'ci-settlement-unknown' }, '2026-12-22T14:13:00Z');
    observe(admission, '2026-12-22T14:14:00Z');
    observe({ proceed: true, reason: 'ci-green' }, '2026-12-22T14:15:00Z');
    assert.equal(evaluate('2026-12-22T14:16:00Z'), undefined);
    assert.equal(evaluate('2026-12-22T14:17:00Z').stallMinutes, 31);
    await assertNoAdmissionPage('2026-12-22T14:17:00Z');

    db.prepare('UPDATE reviewed_prs SET revision_ref = ?').run(NEW_HEAD);
    observe(admission, '2026-12-22T14:18:00Z');
    assert.equal(Math.floor(evaluate('2026-12-22T14:19:00Z').stallMinutes), 95);
  } finally {
    db.close();
  }
});

test('initial green CI preserves the request clock through later CI waits', () => {
  const db = openDb(tempRoot());
  const repo = 'example/search';
  const prNumber = 200;
  const requestedAt = '2026-12-22T12:43:00Z';
  const observe = (proceed, reason, observedAt) => recordTtmRereviewCiAdmission(db, {
    repo, prNumber, headSha: NEW_HEAD, requestedAt, admission: { proceed, reason }, observedAt,
  });
  const stall = now => evaluateTtmFromDb(db, { now }).flags.find(flag => flag.flagKind === 'rereview_unanswered');
  try {
    insertReviewRow(db, {
      repo, prNumber, headSha: NEW_HEAD, reviewedAt: '2026-12-22T11:00:00Z', reviewStatus: 'pending',
    });
    db.prepare('UPDATE reviewed_prs SET rereview_requested_at = ?').run(requestedAt);

    observe(true, 'ci-green', '2026-12-22T12:44:00Z');
    observe(false, 'ci-settlement-unknown', '2026-12-22T13:12:00Z');
    assert.equal(stall('2026-12-22T13:14:00Z').stallMinutes, 31);
    observe(true, 'ci-green', '2026-12-22T13:15:00Z');
    assert.equal(stall('2026-12-22T13:16:00Z').stallMinutes, 33);
  } finally {
    db.close();
  }
});

test('terminal stall and its rollup use the completed verdict and eligibility time of the current head', () => {
  const db = openDb(tempRoot());
  const evaluate = (at = NOW) => evaluateTtmFromDb(db, {
    now: at,
    config: { baseBudgetMinutes: 120, perRoundBudgetMinutes: 10 },
  });
  try {
    insertReviewRow(db, { prNumber: 34, reviewedAt: '2026-08-09T17:00:00Z' });
    insertPass(db, { prNumber: 34, startedAt: '2026-08-09T17:01:00Z', endedAt: '2026-08-09T17:05:00Z' });
    const reviewed = evaluate();
    assert.equal(reviewed.flags[0].flagKind, 'terminal_but_unmerged');
    assert.equal(reviewed.flags[0].terminalUnmergedMinutes, 55);

    db.prepare(`UPDATE reviewed_prs SET revision_ref = ?, reviewer_head_sha = ?,
      review_status = 'pending', rereview_requested_at = '2026-08-09T17:20:00Z'`).run(NEW_HEAD, NEW_HEAD);
    const pending = evaluate();
    assert.deepEqual(pending.flags.map(flag => flag.flagKind), ['rereview_unanswered']);
    assert.equal(pending.rollup.terminalCleanRereviewBlockedOpenCount, 0);

    insertPass(db, { prNumber: 34, attemptNumber: 2, headSha: NEW_HEAD,
      startedAt: '2026-08-09T17:40:00Z', endedAt: null, status: 'running' });
    db.prepare(`UPDATE reviewed_prs SET review_status = 'reviewing',
      reviewer_lease_expires_at = '2026-08-09T18:10:00Z'`).run();
    const running = evaluate();
    assert.deepEqual(running.flags, []);
    assert.equal(running.timelines[0].terminalClean, false);
    assert.equal(running.rollup.terminalButUnmergedOpenCount, 0);

    db.prepare(`UPDATE reviewer_passes SET status = 'completed', ended_at = '2026-08-09T17:42:00Z'
      WHERE head_sha = ?`).run(NEW_HEAD);
    db.prepare(`UPDATE reviewer_passes SET verdict = 'request-changes', ended_at = '2026-08-09T17:45:00Z'
      WHERE head_sha = ?`).run(REVIEWED_HEAD);
    db.prepare(`UPDATE reviewed_prs SET review_status = 'posted', posted_at = '2026-08-09T17:55:00Z'`).run();
    assert.deepEqual(evaluate().flags, []);
    assert.equal(evaluate('2026-08-09T18:06:00Z').flags[0].terminalUnmergedMinutes, 11);
    db.prepare(`UPDATE reviewed_prs SET head_wait_started_at = '2026-08-09T17:57:00Z'`).run();
    assert.deepEqual(evaluate('2026-08-09T18:06:00Z').flags, []);
  } finally {
    db.close();
  }
});

test('a moved head with no review or owner still raises the ownerless flag', () => {
  const db = openDb(tempRoot());
  try {
    insertReviewRow(db, { prNumber: 35, reviewedAt: '2026-08-09T17:00:00Z', headSha: NEW_HEAD });
    insertPass(db, { prNumber: 35, startedAt: '2026-08-09T17:01:00Z', endedAt: '2026-08-09T17:05:00Z' });
    const config = { baseBudgetMinutes: 120, perRoundBudgetMinutes: 10 };
    assert.deepEqual(runTtmTrackerTick(db, { now: NOW, config }).flags, []);
    const result = runTtmTrackerTick(db, { now: '2026-08-09T18:08:00Z', config });
    assert.deepEqual(result.flags.map(flag => [flag.flagKind, flag.details.headSha]), [['ownerless', NEW_HEAD]]);
  } finally {
    db.close();
  }
});

test('a closer audit starts the terminal clock at certification of its own head', () => {
  const hqRoot = tempRoot();
  const db = openDb(tempRoot());
  const evaluate = (now) => evaluateTtmFromDb(db, {
    now, hqRoot, config: { baseBudgetMinutes: 120, perRoundBudgetMinutes: 10 },
  });
  const certify = (headSha, validatedHead, now) => appendAmaAuditAttempt({
    hqRoot, repo: REPO, prNumber: 36, headSha, now,
    attempt: {
      outcome: 'deferred',
      preMergeEligible: false,
      headMatchEvidence: 'ham_terminal_remediation_validated',
      validatedHead,
      eligibilityTrace: { trace: { hamTerminalRemediation: { ok: true } } },
    },
  });
  try {
    insertReviewRow(db, { prNumber: 36, reviewedAt: '2026-08-09T17:00:00Z', headSha: NEW_HEAD });
    insertPass(db, { prNumber: 36, startedAt: '2026-08-09T17:01:00Z', endedAt: '2026-08-09T17:05:00Z',
      verdict: 'request-changes' });
    certify(REVIEWED_HEAD, REVIEWED_HEAD, '2026-08-09T17:10:00Z');
    certify(NEW_HEAD, REVIEWED_HEAD, '2026-08-09T17:15:00Z');
    assert.equal(evaluate(NOW).timelines[0].terminalClean, false);

    certify(NEW_HEAD, NEW_HEAD, '2026-08-09T17:55:00Z');
    assert.deepEqual(evaluate(NOW).flags, []);
    certify(NEW_HEAD, NEW_HEAD, '2026-08-09T18:04:00Z');
    const row = db.prepare('SELECT * FROM reviewed_prs WHERE pr_number = 36').get();
    const passes = db.prepare('SELECT * FROM reviewer_passes WHERE pr_number = 36').all();
    assert.equal(derivePrTtmTimeline(row, passes, { hqRoot }).terminalSince, '2026-08-09T17:55:00.000Z');
    const result = evaluate('2026-08-09T18:06:00Z');
    assert.equal(result.rollup.terminalButUnmergedOpenCount, 1);
    assert.deepEqual(result.flags.map(flag => [flag.flagKind, flag.details.headSha, flag.terminalUnmergedMinutes]),
      [['terminal_but_unmerged', NEW_HEAD, 11]]);
    insertPass(db, { prNumber: 36, headSha: NEW_HEAD, startedAt: '2026-08-09T18:01:00Z',
      endedAt: '2026-08-09T18:05:00Z', verdict: 'request-changes', attemptNumber: 2 });
    const rejected = evaluate('2026-08-09T18:06:00Z');
    const rejectingPasses = db.prepare('SELECT * FROM reviewer_passes WHERE pr_number = 36').all();
    assert.equal(derivePrTtmTimeline(row, rejectingPasses, {}).latestVerdict, 'request-changes');
    assert.equal(rejected.timelines[0].latestVerdict, 'request-changes');
    assert.equal(rejected.rollup.terminalButUnmergedOpenCount, 0);
  } finally {
    db.close();
  }
});

test('rounds-aware budget flags a 0-round overdue PR but not a 3-round PR within expanded budget', () => {
  const rootDir = tempRoot();
  const db = openDb(rootDir);
  try {
    insertReviewRow(db, {
      prNumber: 806,
      reviewedAt: '2026-08-09T17:40:00.000Z',
      postedAt: '2026-08-09T17:50:00.000Z',
    });
    insertPass(db, {
      prNumber: 806,
      attemptNumber: 1,
      startedAt: '2026-08-09T17:45:00.000Z',
      endedAt: '2026-08-09T17:50:00.000Z',
    });

    insertReviewRow(db, {
      prNumber: 5102,
      reviewedAt: '2026-08-09T17:10:00.000Z',
      postedAt: '2026-08-09T17:55:00.000Z',
    });
    for (const attemptNumber of [1, 2, 3, 4]) {
      insertPass(db, {
        prNumber: 5102,
        attemptNumber,
        startedAt: `2026-08-09T17:${10 + attemptNumber * 8}:00.000Z`,
        endedAt: `2026-08-09T17:${14 + attemptNumber * 8}:00.000Z`,
      });
    }

    const result = evaluateTtmFromDb(db, {
      now: () => new Date(NOW),
      config: { baseBudgetMinutes: 15, perRoundBudgetMinutes: 20, terminalUnmergedMinutes: 120 },
    });
    const budgetFlags = result.flags.filter((flag) => flag.flagKind === 'round_budget_breach');
    assert.deepEqual(budgetFlags.map((flag) => flag.prNumber), [806]);
    assert.equal(result.timelines.find((row) => row.prNumber === 5102).reviewRounds, 3);
  } finally {
    db.close();
  }
});

test('terminal-but-unmerged flags settled clean PRs distinctly from under-review PRs', () => {
  const rootDir = tempRoot();
  const db = openDb(rootDir);
  try {
    insertReviewRow(db, {
      prNumber: 1,
      reviewedAt: '2026-08-09T17:30:00.000Z',
      postedAt: '2026-08-09T17:35:00.000Z',
    });
    insertPass(db, {
      prNumber: 1,
      startedAt: '2026-08-09T17:31:00.000Z',
      endedAt: '2026-08-09T17:35:00.000Z',
      verdict: 'comment-only',
    });

    insertReviewRow(db, {
      prNumber: 2,
      reviewedAt: '2026-08-09T17:30:00.000Z',
      reviewStatus: 'reviewing',
      postedAt: null,
    });
    insertPass(db, {
      prNumber: 2,
      startedAt: '2026-08-09T17:31:00.000Z',
      endedAt: null,
      status: 'running',
      verdict: null,
    });

    const result = evaluateTtmFromDb(db, {
      now: () => new Date(NOW),
      config: { baseBudgetMinutes: 120, perRoundBudgetMinutes: 10, terminalUnmergedMinutes: 10 },
    });
    const terminalFlags = result.flags.filter((flag) => flag.flagKind === 'terminal_but_unmerged');
    assert.deepEqual(terminalFlags.map((flag) => flag.prNumber), [1]);
    assert.ok(!result.flags.some((flag) => flag.prNumber === 2 && flag.flagKind === 'terminal_but_unmerged'));
  } finally {
    db.close();
  }
});

test('rollup computes median, p90, open breaches, and 12h terminal stall duration', () => {
  const rootDir = tempRoot();
  const db = openDb(rootDir);
  try {
    insertReviewRow(db, {
      prNumber: 10,
      reviewedAt: '2026-08-09T15:00:00.000Z',
      prState: 'merged',
      mergedAt: '2026-08-09T15:10:00.000Z',
      postedAt: '2026-08-09T15:05:00.000Z',
    });
    insertReviewRow(db, {
      prNumber: 11,
      reviewedAt: '2026-08-09T15:00:00.000Z',
      prState: 'merged',
      mergedAt: '2026-08-09T15:30:00.000Z',
      postedAt: '2026-08-09T15:25:00.000Z',
    });
    insertReviewRow(db, {
      prNumber: 12,
      reviewedAt: '2026-08-09T15:00:00.000Z',
      prState: 'merged',
      mergedAt: '2026-08-09T16:00:00.000Z',
      postedAt: '2026-08-09T15:55:00.000Z',
    });
    insertReviewRow(db, {
      prNumber: 13,
      reviewedAt: '2026-08-09T17:30:00.000Z',
      postedAt: '2026-08-09T17:40:00.000Z',
    });
    insertPass(db, {
      prNumber: 13,
      startedAt: '2026-08-09T17:35:00.000Z',
      endedAt: '2026-08-09T17:40:00.000Z',
    });

    const tick = runTtmTrackerTick(db, {
      now: () => new Date(NOW),
      config: { baseBudgetMinutes: 15, perRoundBudgetMinutes: 10, terminalUnmergedMinutes: 10 },
    });

    assert.equal(tick.rollup.medianTimeToMergeMinutes, 30);
    assert.equal(tick.rollup.p90TimeToMergeMinutes, 54);
    assert.equal(tick.rollup.openPrsBreachingBudget, 1);
    assert.equal(tick.rollup.terminalButUnmergedStallsLast12h, 1);
    assert.equal(tick.rollup.terminalButUnmergedMaxDurationMinutesLast12h, 20);
  } finally {
    db.close();
  }
});

test('rollup includes current terminal stall duration when activation event aged out of the window', () => {
  const rootDir = tempRoot();
  const db = openDb(rootDir);
  try {
    insertReviewRow(db, {
      prNumber: 14,
      reviewedAt: '2026-08-09T17:25:00.000Z',
      postedAt: '2026-08-09T17:30:00.000Z',
    });
    insertPass(db, {
      prNumber: 14,
      startedAt: '2026-08-09T17:26:00.000Z',
      endedAt: '2026-08-09T17:30:00.000Z',
    });

    runTtmTrackerTick(db, {
      now: () => new Date('2026-08-09T17:42:00.000Z'),
      config: {
        baseBudgetMinutes: 15,
        perRoundBudgetMinutes: 10,
        terminalUnmergedMinutes: 10,
        rollupWindowHours: 0.25,
      },
    });
    const tick = runTtmTrackerTick(db, {
      now: () => new Date(NOW),
      config: {
        baseBudgetMinutes: 15,
        perRoundBudgetMinutes: 10,
        terminalUnmergedMinutes: 10,
        rollupWindowHours: 0.25,
      },
    });

    assert.equal(tick.rollup.terminalButUnmergedStallsLast12h, 1);
    assert.equal(tick.rollup.terminalButUnmergedMaxDurationMinutesLast12h, 30);
    assert.equal(tick.rollup.terminalButUnmergedTotalDurationMinutesLast12h, 30);
  } finally {
    db.close();
  }
});

test('rollup uses resolved terminal stall duration instead of the activation threshold duration', () => {
  const rootDir = tempRoot();
  const db = openDb(rootDir);
  try {
    insertReviewRow(db, {
      prNumber: 15,
      reviewedAt: '2026-08-09T17:25:00.000Z',
      postedAt: '2026-08-09T17:30:00.000Z',
    });
    insertPass(db, {
      prNumber: 15,
      startedAt: '2026-08-09T17:26:00.000Z',
      endedAt: '2026-08-09T17:30:00.000Z',
    });

    runTtmTrackerTick(db, {
      now: () => new Date('2026-08-09T17:42:00.000Z'),
      config: { baseBudgetMinutes: 15, perRoundBudgetMinutes: 10, terminalUnmergedMinutes: 10 },
    });
    runTtmTrackerTick(db, {
      now: () => new Date(NOW),
      config: { baseBudgetMinutes: 15, perRoundBudgetMinutes: 10, terminalUnmergedMinutes: 10 },
    });
    db.prepare("UPDATE reviewed_prs SET pr_state = 'merged', merged_at = ? WHERE pr_number = ?")
      .run('2026-08-09T18:05:00.000Z', 15);
    const tick = runTtmTrackerTick(db, {
      now: () => new Date('2026-08-09T18:06:00.000Z'),
      config: { baseBudgetMinutes: 15, perRoundBudgetMinutes: 10, terminalUnmergedMinutes: 10 },
    });

    assert.equal(tick.rollup.terminalButUnmergedOpenCount, 0);
    assert.equal(tick.rollup.terminalButUnmergedStallsLast12h, 1);
    assert.equal(tick.rollup.terminalButUnmergedMaxDurationMinutesLast12h, 30);
    assert.equal(tick.rollup.terminalButUnmergedTotalDurationMinutesLast12h, 30);
  } finally {
    db.close();
  }
});

test('tick reuses pre-sync event rows and in-memory sync writes instead of querying events twice', () => {
  const rootDir = tempRoot();
  const db = openDb(rootDir);
  try {
    insertReviewRow(db, {
      prNumber: 16,
      reviewedAt: '2026-08-09T17:25:00.000Z',
      postedAt: '2026-08-09T17:30:00.000Z',
    });
    insertPass(db, {
      prNumber: 16,
      startedAt: '2026-08-09T17:26:00.000Z',
      endedAt: '2026-08-09T17:30:00.000Z',
    });

    runTtmTrackerTick(db, {
      now: () => new Date('2026-08-09T17:42:00.000Z'),
      config: { baseBudgetMinutes: 15, perRoundBudgetMinutes: 10, terminalUnmergedMinutes: 10 },
    });
    runTtmTrackerTick(db, {
      now: () => new Date(NOW),
      config: { baseBudgetMinutes: 15, perRoundBudgetMinutes: 10, terminalUnmergedMinutes: 10 },
    });
    db.prepare("UPDATE reviewed_prs SET pr_state = 'merged', merged_at = ? WHERE pr_number = ?")
      .run('2026-08-09T18:05:00.000Z', 16);

    const { counts, db: countedDb } = countFlagEventSelects(db);
    const tick = runTtmTrackerTick(countedDb, {
      now: () => new Date('2026-08-09T18:06:00.000Z'),
      config: { baseBudgetMinutes: 15, perRoundBudgetMinutes: 10, terminalUnmergedMinutes: 10 },
    });

    assert.equal(counts.flagEventSelects, 1);
    assert.equal(tick.eventRows.length, 3);
    assert.equal(tick.sync.eventRows.length, 3);
    assert.equal(tick.sync.eventRows.find(row => row.flag_kind === 'ownerless').state, 'resolved');
    assert.equal(tick.rollup.terminalButUnmergedStallsLast12h, 1);
    assert.equal(tick.rollup.terminalButUnmergedMaxDurationMinutesLast12h, 30);
  } finally {
    db.close();
  }
});

test('situational event gating does not refire unchanged active flags and records resolution', () => {
  const rootDir = tempRoot();
  const db = openDb(rootDir);
  try {
    insertReviewRow(db, {
      prNumber: 20,
      reviewedAt: '2026-08-09T17:30:00.000Z',
      postedAt: '2026-08-09T17:35:00.000Z',
    });
    insertPass(db, {
      prNumber: 20,
      startedAt: '2026-08-09T17:31:00.000Z',
      endedAt: '2026-08-09T17:35:00.000Z',
    });

    const first = runTtmTrackerTick(db, {
      now: () => new Date(NOW),
      config: { baseBudgetMinutes: 15, perRoundBudgetMinutes: 10, terminalUnmergedMinutes: 10 },
    });
    const second = runTtmTrackerTick(db, {
      now: () => new Date('2026-08-09T18:01:00.000Z'),
      config: { baseBudgetMinutes: 15, perRoundBudgetMinutes: 10, terminalUnmergedMinutes: 10 },
    });
    assert.equal(first.sync.activated, 2);
    assert.equal(second.sync.activated, 0);
    assert.equal(second.sync.refreshed, 2);

    db.prepare("UPDATE reviewed_prs SET pr_state = 'merged', merged_at = ? WHERE pr_number = ?")
      .run('2026-08-09T18:02:00.000Z', 20);
    const resolved = runTtmTrackerTick(db, {
      now: () => new Date('2026-08-09T18:03:00.000Z'),
      config: { baseBudgetMinutes: 15, perRoundBudgetMinutes: 10, terminalUnmergedMinutes: 10 },
    });
    assert.equal(resolved.sync.resolved, 2);
    const events = db.prepare('SELECT state, COUNT(*) AS count FROM ttm_flag_events GROUP BY state').all();
    assert.deepEqual(events, [
      { state: 'active', count: 2 },
      { state: 'resolved', count: 2 },
    ]);
  } finally {
    db.close();
  }
});

test('flag event writes are transactionally stash-and-fail proof', () => {
  const rootDir = tempRoot();
  const db = openDb(rootDir);
  try {
    insertReviewRow(db, {
      prNumber: 30,
      reviewedAt: '2026-08-09T17:30:00.000Z',
      postedAt: '2026-08-09T17:35:00.000Z',
    });
    insertPass(db, {
      prNumber: 30,
      startedAt: '2026-08-09T17:31:00.000Z',
      endedAt: '2026-08-09T17:35:00.000Z',
    });
    db.prepare(
      `CREATE TRIGGER ttm_flag_events_fail
         BEFORE INSERT ON ttm_flag_events
       BEGIN
         SELECT RAISE(ABORT, 'injected ttm flag event failure');
       END`
    ).run();
    assert.throws(() => runTtmTrackerTick(db, {
      now: () => new Date(NOW),
      config: { baseBudgetMinutes: 15, perRoundBudgetMinutes: 10, terminalUnmergedMinutes: 10 },
    }), /injected ttm flag event failure/);
    const eventCount = db.prepare('SELECT COUNT(*) AS count FROM ttm_flag_events').get().count;
    const stateCount = db.prepare('SELECT COUNT(*) AS count FROM ttm_flag_state').get().count;
    assert.equal(eventCount, 0);
    assert.equal(stateCount, 0);
  } finally {
    db.close();
  }
});
