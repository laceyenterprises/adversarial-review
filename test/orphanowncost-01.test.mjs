import test, { mock } from 'node:test';
import os from 'node:os';
import fs, { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { acquireAmaCloserLease } from '../src/ama/closer-lease.mjs';
import { probeOrphanOwnership, recoverOrphan } from '../src/ama/orphan-watchdog.mjs';
import { createProcessIdentityMemo } from '../src/ama/process-identity-memo.mjs';
import { pruneQueueJobRecords, readQueueJobRecord, _resetQueueJobRecordCacheForTests } from '../src/ama/queue-job-record-cache.mjs';

mock.method(os, 'loadavg', () => [0, 0, 0]);

const NOW = '2026-10-11T16:00:00.000Z';
const WATCHER_STARTED = '2026-10-11T15:00:00.000Z';
const root = t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'orphanowncost-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  return rootDir;
};
const quiet = (path, ms = 60_000) => { const at = new Date(Date.parse(NOW) - ms); utimesSync(path, at, at); };

function queueJob(rootDir, bucket, name, value) {
  const dir = join(rootDir, 'data', 'follow-up-jobs', bucket);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(value));
  quiet(path);
  return path;
}

// Several PRs' proofs in one pass read the host-wide job queue once.
test('ORPHANOWNCOST-01: concurrent proofs parse each queue job file once and decide per PR', async t => {
  _resetQueueJobRecordCacheForTests();
  const rootDir = root(t);
  const prs = [101, 102, 103];
  for (let i = 0; i < 20; i++) queueJob(rootDir, 'pending', `example__other-pr-${900 + i}-x.json`, { repo: 'example/other', prNumber: 900 + i });
  // PR 102 has a live remediation job; 101 and 103 have none.
  queueJob(rootDir, 'in-progress', 'example__repo-pr-102-x.json', { repo: 'example/repo', prNumber: 102,
    status: 'in_progress', lastHeartbeatAt: NOW, headSha: 'h' });
  const reads = [];
  const real = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (path, ...rest) => { reads.push(String(path)); return real(path, ...rest); });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const probe = prNumber => probeOrphanOwnership({ rootDir, repo: 'example/repo', prNumber, headSha: 'h',
    now: NOW, includeOwnerEvidence: true, processKillImpl: () => {},
    readStatusImpl: async () => ({ ok: true, row: { status: 'failed' } }) });
  const results = await Promise.all(prs.map(probe));
  const queueReads = reads.filter(path => path.includes('/follow-up-jobs/pending/') || path.includes('/follow-up-jobs/in-progress/'));
  assert.equal(queueReads.length, 21, 'each queue file is read once across the three proofs');
  assert.deepEqual(results.map(r => [r.owned, r.proof]), [[false, undefined], [true, 'live-remediator'], [false, undefined]]);
  // A second pass reuses the quiet files entirely.
  await Promise.all(prs.map(probe));
  assert.equal(reads.filter(path => path.includes('/follow-up-jobs/')).length, queueReads.length);
});

test('ORPHANOWNCOST-01: a rewritten or racy queue job is never served from the cache', t => {
  _resetQueueJobRecordCacheForTests();
  const rootDir = root(t);
  const path = queueJob(rootDir, 'in-progress', 'job.json', { v: 1 });
  const now = Date.parse(NOW);
  assert.equal(readQueueJobRecord(path, { nowMs: now }).v, 1);
  writeFileSync(path, JSON.stringify({ v: 2, pad: 'longer' }));
  assert.equal(readQueueJobRecord(path, { nowMs: now }).v, 2, 'changed stat re-reads');
  // A file touched within the settle window is not trusted for a later read.
  const fresh = new Date(now - 100);
  utimesSync(path, fresh, fresh);
  assert.equal(readQueueJobRecord(path, { nowMs: now }).v, 2);
  writeFileSync(path, JSON.stringify({ v: 3, pad: 'longer' }));
  utimesSync(path, fresh, fresh);
  assert.equal(readQueueJobRecord(path, { nowMs: now }).v, 3, 'racy entries are not cached');
  rmSync(path);
  assert.throws(() => readQueueJobRecord(path, { nowMs: now }), { code: 'ENOENT' });
});

test('queue memo prunes departed paths and evicts the least recently read job', () => {
  _resetQueueJobRecordCacheForTests();
  const reads = [];
  const fsImpl = {
    statSync: () => ({ ino: 1n, size: 2n, mtimeNs: 1n }),
    readFileSync: path => { reads.push(path); return '{}'; },
  };
  const read = path => readQueueJobRecord(path, { fsImpl, nowMs: 3_000 });
  const active = '/fixture/pending/active.json';
  const departed = '/fixture/pending/departed.json';
  const inProgress = '/fixture/in-progress/handoff.json';
  read(active);
  read(departed);
  read(inProgress);
  pruneQueueJobRecords('/fixture/pending', ['active.json']);
  read(active);
  read(inProgress);
  read(departed);
  assert.deepEqual(reads, [active, departed, inProgress, departed]);

  for (let index = 0; index < 3_997; index += 1) read(`/fixture/pending/job-${index}.json`);
  read(active);
  read('/fixture/pending/new.json');
  read(active);
  read(inProgress);
  assert.deepEqual(reads.slice(-2), ['/fixture/pending/new.json', inProgress]);
});

test('ORPHANOWNCOST-01: unreadable queue records still make the proof uncertain', async t => {
  _resetQueueJobRecordCacheForTests();
  const rootDir = root(t);
  const dir = join(rootDir, 'data', 'follow-up-jobs', 'pending');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'example__repo-pr-7-x.json'), '{not json');
  const result = await probeOrphanOwnership({ rootDir, repo: 'example/repo', prNumber: 7, headSha: 'h',
    now: NOW, processKillImpl: () => {}, readStatusImpl: async () => ({ ok: true, row: { status: 'failed' } }) });
  assert.equal(result.uncertain, true);
  assert.deepEqual(result.reasons, ['dispatch-record-unreadable']);
});

test('ORPHANOWNCOST-01: PRs leased to one watcher share one process-identity probe', async t => {
  const rootDir = root(t);
  const spawned = [];
  const capture = pid => { spawned.push(pid); return { pid, startedAt: WATCHER_STARTED }; };
  const watcherPid = 424242;
  const prs = [201, 202, 203];
  for (const prNumber of prs) {
    acquireAmaCloserLease({ rootDir, repo: 'example/repo', prNumber, headSha: 'h', now: NOW, watcherPid,
      captureProcessImpl: capture });
  }
  spawned.length = 0;
  const memo = createProcessIdentityMemo(capture, { windowMs: 5_000, now: () => 1_000 });
  const results = await Promise.all(prs.map(prNumber => probeOrphanOwnership({ rootDir, repo: 'example/repo',
    prNumber, headSha: 'h', now: NOW, processKillImpl: () => {}, captureProcessImpl: memo,
    readStatusImpl: async () => { throw new Error('a live pending lease needs no ledger read'); } })));
  assert.deepEqual(results.map(r => r.proof), Array(3).fill('pending-closer-lease'));
  assert.deepEqual(spawned, [watcherPid]);
});

test('ORPHANOWNCOST-01: the process-identity memo expires, and never keeps an unreadable capture', () => {
  let clock = 0, startedAt = WATCHER_STARTED, calls = 0;
  const memo = createProcessIdentityMemo(pid => { calls++; return { pid, startedAt }; }, { windowMs: 1_000, now: () => clock });
  memo(7); memo(7);
  assert.equal(calls, 1);
  clock = 1_000; startedAt = null;
  assert.equal(memo(7).startedAt, null);
  assert.equal(calls, 2, 'expired window re-captures');
  memo(7);
  assert.equal(calls, 3, 'an unreadable capture is retried, not reused');
});

test('an explicit process capture override bypasses the memo without replacing default evidence', () => {
  const memo = createProcessIdentityMemo((pid, options) => ({
    pid, startedAt: options?.startedAt ?? WATCHER_STARTED,
  }), { now: () => 1_000 });
  assert.equal(memo(7).startedAt, WATCHER_STARTED);
  assert.equal(memo(7, { startedAt: NOW }).startedAt, NOW);
  assert.equal(memo(7).startedAt, WATCHER_STARTED);
});

test('ORPHANOWNCOST-01: ownership sub-phase timings are emitted under orphan-ownership/*', async t => {
  _resetQueueJobRecordCacheForTests();
  const rootDir = root(t);
  const steps = [];
  const time = (step, run) => { steps.push(step); return run(); };
  acquireAmaCloserLease({ rootDir, repo: 'example/repo', prNumber: 301, headSha: 'h', now: NOW, watcherPid: 424242,
    captureProcessImpl: pid => ({ pid, startedAt: WATCHER_STARTED }) });
  await probeOrphanOwnership({ rootDir, repo: 'example/repo', prNumber: 302, headSha: 'h', now: NOW, time,
    processKillImpl: () => {}, readStatusImpl: async () => ({ ok: true, row: { status: 'failed' } }) });
  assert.deepEqual(steps, ['dispatch-records/pending', 'dispatch-records/in-progress',
    'dispatch-records/ama-closer-dispatches', 'dispatch-records/merge-agent-dispatches']);
  steps.length = 0;
  await probeOrphanOwnership({ rootDir, repo: 'example/repo', prNumber: 301, headSha: 'h', now: NOW, time,
    processKillImpl: () => {}, captureProcessImpl: pid => ({ pid, startedAt: WATCHER_STARTED }),
    readStatusImpl: async () => ({ ok: true, row: { status: 'failed' } }) });
  assert.deepEqual(steps, ['lease-process-identity']);
});

test('ORPHANOWNCOST-01: recoverOrphan forwards ownershipTime to the ownership probe', async t => {
  const rootDir = root(t);
  let forwarded;
  const ownershipTime = (step, run) => run();
  await recoverOrphan({ rootDir, repo: 'example/repo', prNumber: 1, headSha: 'h',
    candidate: { prState: 'open', headSha: 'h' }, result: { amaEnabled: true, reason: 'x' }, ownershipTime,
    hasOwnerImpl: async options => { forwarded = options.time; return { owned: true }; } });
  assert.equal(forwarded, ownershipTime);
});
