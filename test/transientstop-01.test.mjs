import { assertHoldRecord } from '../src/ama/hold-record.mjs';
import { readHammerStopHoldForHead, readHammerStopForHead } from '../src/ama/hammer-stop-hold.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import {
  evaluateHammerStopHold,
  HISTORY_READ_FAILURE_PAGE_GRACE_MS,
  _resetHammerStopHoldPageDebounceForTests,
} from '../src/ama/hammer-stop-hold.mjs';
import { maybeDispatchAmaCloser, readAmaCloserDispatchRecord, updateAmaCloserDispatchRecord } from '../src/ama/dispatch-closer.mjs';
import { runPostedReviewHandlersFairly } from '../src/watcher-poll-fairness.mjs';
import { writeAmaAuditEntry } from '../src/ama/audit.mjs';
import { createNoProgressLaneGate } from '../src/posted-review-row.mjs';
import { noProgressLaneFilePath, readNoProgressLane, recordNoProgressLaneRun, recordNoProgressLaneSkip } from '../src/watcher-no-progress-lane.mjs';

const repo = 'fixture/repo';
const head = 'a'.repeat(40);
const start = Date.parse('2026-10-01T00:00:00Z');
const at = ms => new Date(start + ms).toISOString();
const logger = { log() {}, info() {}, warn() {}, error() {} };

function fixture(t, predicate = 'history-read-failed') {
  _resetHammerStopHoldPageDebounceForTests();
  const rootDir = mkdtempSync(join(tmpdir(), 'transientstop-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const pages = [];
  const args = {
    rootDir, hqRoot: rootDir, repo, prNumber: 1, headSha: head,
    prMetadata: { headSha: head, mergeableState: 'MERGEABLE', statusCheckRollup: [] },
    // An old audit must not turn the first failed probe into an immediate page.
    readAuditImpl: () => ({ attempts: [{ head, outcome: 'failed-without-merge',
      reason: predicate, startedAt: at(-45 * 60_000), path: 'hammer' }] }),
    deliverAlertImpl: async (text, options) => pages.push({ text, options }), logger,
  };
  return { args, pages };
}

test('FINALCLOSE-01: history read failures release immediately without their old stop-hold page', async t => {
  const { args, pages } = fixture(t);
  for (const ms of [0, 5 * 60_000, HISTORY_READ_FAILURE_PAGE_GRACE_MS, 15 * 60_000]) {
    const result = await evaluateHammerStopHold({ ...args, now: at(ms) });
    assert.equal(result.action, 'release');
    assert.deepEqual(result.changed, ['history-read-retry']);
    assert.equal(pages.length, 0);
    _resetHammerStopHoldPageDebounceForTests();
  }
});

test('FINALCLOSE-01: deterministic and other evidence stop predicates keep their holds', async t => {
  for (const predicate of ['ci-not-green']) {
    const other = fixture(t, predicate);
    assert.equal((await evaluateHammerStopHold({ ...other.args, now: at(0) })).action, 'hold');
    assert.equal(other.pages.length, 1, predicate);
    const stop = readHammerStopForHead(other.args);
    assertHoldRecord(readHammerStopHoldForHead({ ...other.args, stopKey: stop.stopKey }));
    await evaluateHammerStopHold({ ...other.args, now: at(5 * 60_000) });
    assert.equal(other.pages.length, 1, predicate);
  }
});

function stopAudit(rootDir, predicate) {
  writeAmaAuditEntry({ hqRoot: rootDir, repo, prNumber: 1, headSha: head, now: at(0),
    attempt: { outcome: 'failed-without-merge', reason: predicate, head, path: 'hammer' } });
}

test('TRANSIENTSTOP-01: evidence stops become due at five minutes despite a slow lane and no review event', async t => {
  for (const predicate of ['history-read-failed',
    'companion-submodule-pr-unmerged', 'companion-float-pending', 'ci-not-green']) {
    const { args } = fixture(t, predicate);
    stopAudit(args.rootDir, predicate);
    const identity = { repo, prNumber: 1 };
    for (let i = 0; i < 20; i++) recordNoProgressLaneRun(args.rootDir, identity, {
      headSha: head, fingerprint: 'unchanged-review', now: at(0), logger,
    });
    const gate = createNoProgressLaneGate({ rootDir: args.rootDir, hqRoot: args.rootDir,
      readReviewRow: () => ({ reviewer_head_sha: head }), now: () => at(5 * 60_000), logger });
    const handler = { repoPath: repo, prNumber: 1, headSha: head };
    assert.equal(gate.evaluate(handler).run, predicate !== 'ci-not-green', predicate);
  }
});

test('TRANSIENTSTOP-01: rapid ticks, wake priority and the idle floor respect evidence cadence across restart', async t => {
  const { args } = fixture(t);
  stopAudit(args.rootDir, 'history-read-failed');
  let clock = at(0), runs = 0;
  const makeGate = () => createNoProgressLaneGate({ rootDir: args.rootDir, hqRoot: args.rootDir,
    readReviewRow: () => ({ reviewer_head_sha: head }), now: () => clock, logger });
  let gate = makeGate();
  const handler = { repoPath: repo, prNumber: 1, headSha: head, run: async () => { runs++; } };
  const poll = () => runPostedReviewHandlersFairly({ handlers: [handler], laneGate: gate,
    priorityTargets: [{ repo, prNumber: 1 }], budgetMs: 30_000, handlerTimeoutMs: 20_000, logger });
  await poll();
  assert.equal(runs, 1, 'missing ledger gets one initial walk');
  for (const ms of [1, 60_000, 240_000, 299_999]) {
    clock = at(ms);
    gate = makeGate();
    await poll();
    assert.equal(runs, 1, 'neither scheduler override can bypass the interval');
    assert.equal(readNoProgressLane(args.rootDir, { repo, prNumber: 1 }).lastRunAt, at(0));
  }
  clock = at(300_000);
  await poll();
  assert.equal(runs, 2);
  clock = at(300_001);
  await poll();
  assert.equal(runs, 2, 'the second walk starts a new interval');
  assert.equal(gate.evaluate({ ...handler, headSha: 'b'.repeat(40) }).run, true);
});

test('FINALCLOSE-01: released historical transport stops use ordinary backoff', async t => {
  for (const release of [false, true]) {
    const { args, pages } = fixture(t);
    stopAudit(args.rootDir, 'history-read-failed');
    await evaluateHammerStopHold({ ...args, readAuditImpl: undefined, now: at(0) });
    await evaluateHammerStopHold({ ...args, readAuditImpl: undefined, now: at(600_000),
      ...(release ? { fetchPrimaryChangeImpl: async () => ({ headSha: head, hasHammerCommits: false }) } : {}) });
    assert.equal(pages.length, 0);
    const identity = { repo, prNumber: 1 };
    for (let i = 0; i < 20; i++) recordNoProgressLaneRun(args.rootDir, identity, {
      headSha: head, fingerprint: 'unchanged-review', now: at(600_000), logger });
    const gate = createNoProgressLaneGate({ rootDir: args.rootDir, hqRoot: args.rootDir,
      readReviewRow: () => ({ reviewer_head_sha: head }), now: () => at(900_000), logger });
    const handler = { repoPath: repo, prNumber: 1, headSha: head };
    assert.equal(gate.evaluate(handler).run, false, release ? 'released but waiting for checks/capacity' : 'paged');
    for (let i = 0; i < 12; i++) recordNoProgressLaneSkip(args.rootDir, identity, { headSha: head, now: at(900_000) });
    assert.equal(gate.evaluate(handler).run, true, 'normal backoff still eventually admits');
  }
});

test('TRANSIENTSTOP-01: legacy last-run fallback survives repeated skipped polls', t => {
  const { args } = fixture(t);
  stopAudit(args.rootDir, 'history-read-failed');
  const identity = { repo, prNumber: 1 };
  recordNoProgressLaneRun(args.rootDir, identity, { headSha: head, fingerprint: 'unchanged', now: at(0) });
  const legacy = readNoProgressLane(args.rootDir, identity);
  delete legacy.lastRunAt;
  writeFileSync(noProgressLaneFilePath(args.rootDir, identity), JSON.stringify(legacy));
  let clock = at(60_000);
  const gate = createNoProgressLaneGate({ rootDir: args.rootDir, hqRoot: args.rootDir,
    readReviewRow: () => ({ reviewer_head_sha: head }), now: () => clock, logger });
  const handler = { repoPath: repo, prNumber: 1, headSha: head };
  assert.equal(gate.evaluate(handler).run, false);
  clock = at(299_999);
  assert.equal(gate.evaluate(handler).run, false);
  clock = at(300_000);
  assert.equal(gate.evaluate(handler).run, true);
});

test('TRANSIENTSTOP-01: review-row read faults retain head-based evidence cadence and ordinary backoff', t => {
  for (const evidenceStop of [false, true]) {
    const { args } = fixture(t);
    if (evidenceStop) stopAudit(args.rootDir, 'history-read-failed');
    const identity = { repo, prNumber: 1 };
    for (let i = 0; i < 20; i++) recordNoProgressLaneRun(args.rootDir, identity, {
      headSha: head, fingerprint: 'unchanged', now: at(0), logger,
    });
    const warnings = [];
    let clock = at(60_000);
    const gate = createNoProgressLaneGate({ rootDir: args.rootDir, hqRoot: args.rootDir,
      readReviewRow: () => { throw new Error('SQLITE_BUSY: database is locked'); },
      now: () => clock, logger: { ...logger, warn: message => warnings.push(message) } });
    const handler = { repoPath: repo, prNumber: 1, headSha: head };
    const waiting = gate.evaluate(handler);
    assert.equal(waiting.run, false);
    assert.equal(waiting.reason, evidenceStop ? 'hammer-evidence-wait' : 'slow-lane-backoff');
    clock = at(300_000);
    const due = gate.evaluate(handler);
    assert.equal(due.run, evidenceStop);
    assert.equal(due.reason, evidenceStop ? 'hammer-evidence-due' : 'slow-lane-backoff');
    assert.equal(warnings.length, 2);
    assert.match(warnings[0], /review-row read failed for fixture\/repo#1 .*SQLITE_BUSY.*evaluating by head/);
  }
});

test('TRANSIENTSTOP-01: skips preserve explicit null last-run timestamps', t => {
  const { args } = fixture(t);
  const identity = { repo, prNumber: 1 };
  recordNoProgressLaneRun(args.rootDir, identity, { headSha: head, fingerprint: 'unchanged', now: null, logger });
  const ledger = readNoProgressLane(args.rootDir, identity);
  ledger.updatedAt = at(0);
  writeFileSync(noProgressLaneFilePath(args.rootDir, identity), JSON.stringify(ledger));
  for (const ms of [60_000, 120_000]) {
    recordNoProgressLaneSkip(args.rootDir, identity, { headSha: head, now: at(ms), logger });
    const skipped = readNoProgressLane(args.rootDir, identity);
    assert.equal(skipped.lastRunAt, null);
    assert.equal(skipped.updatedAt, at(ms));
    assert.equal(skipped.skippedTicks, ms / 60_000);
  }
});

test('TRANSIENTSTOP-01: explicit null run anchor admits an evidence walk despite recent skips', t => {
  const { args } = fixture(t);
  stopAudit(args.rootDir, 'history-read-failed');
  const identity = { repo, prNumber: 1 };
  recordNoProgressLaneRun(args.rootDir, identity, { headSha: head, fingerprint: 'unchanged', now: null, logger });
  recordNoProgressLaneSkip(args.rootDir, identity, { headSha: head, now: at(60_000), logger });
  const gate = createNoProgressLaneGate({ rootDir: args.rootDir, hqRoot: args.rootDir,
    readReviewRow: () => ({ reviewer_head_sha: head }), now: () => at(60_001), logger });
  const decision = gate.evaluate({ repoPath: repo, prNumber: 1, headSha: head });
  assert.equal(decision.run, true);
  assert.equal(decision.reason, 'hammer-evidence-due');
});
