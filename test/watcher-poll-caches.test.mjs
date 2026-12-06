import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { persistTicketPipelinePauseRootStatus } from '../src/adapters/operator/linear-triage/index.mjs';
import Database from 'better-sqlite3';
import {
  createImmutableCommitCache,
  fetchVerifiedCommitFromLocalGit,
  getHeadCloserCommitSuppression,
} from '../src/head-closer-commit-suppression.mjs';
import {
  computeVocabularyFatigueFindingForPR,
  resetVocabularyFatigueCacheForTests,
} from '../src/vocabulary-fatigue.mjs';
import { observeTtmReviewLane } from '../src/ttm-owner.mjs';
import { ensureReviewStateSchema } from '../src/review-state.mjs';

const HEAD = 'a'.repeat(40);
const OTHER_HEAD = 'b'.repeat(40);
const quiet = { warn() {}, debug() {}, log() {} };

// A synthetic checkout inventory plus a git that answers the three reads the
// closer-commit identity makes, counting every spawn by kind.
function makeCounters() {
  const counts = { hq: 0, show: 0, diffTree: 0 };
  const execFileImpl = async (bin, args) => {
    if (bin === 'hq') {
      counts.hq++;
      return { stdout: JSON.stringify({ repos: [{ name: 'project', checkoutPath: '/fixture/checkout' }], errors: [] }) };
    }
    const sha = String(args.at(-1)).replace('^{commit}', '');
    if (args.includes('diff-tree')) { counts.diffTree++; return { stdout: 'src/a.mjs\n' }; }
    counts.show++;
    if (args.includes('--format=%B')) return { stdout: 'synthetic builder commit\n' };
    return { stdout: `${sha} ${'c'.repeat(40)}\0author@example.test\0committer@example.test` };
  };
  return { counts, execFileImpl };
}

const localRead = (execFileImpl, headSha, commitCache) => fetchVerifiedCommitFromLocalGit({
  repoPath: 'example/project', prNumber: 1, headSha, hqRoot: '/fixture/hq',
  execFileImpl, logger: quiet, retryBackoffMs: [], ...(commitCache ? { commitCache } : {}),
});

test('local closer-commit identity is read once per full SHA when the caller owns a cache', async () => {
  const { counts, execFileImpl } = makeCounters();
  const commitCache = createImmutableCommitCache();
  const first = await localRead(execFileImpl, HEAD, commitCache);
  const spawnsAfterFirst = counts.show + counts.diffTree;
  const second = await localRead(execFileImpl, HEAD, commitCache);
  assert.deepEqual(second, first);
  assert.equal(counts.show + counts.diffTree, spawnsAfterFirst, 'an unchanged second pass spawns no git');
  assert.equal(counts.hq, 1, 'the checkout inventory is also reused');

  await localRead(execFileImpl, OTHER_HEAD, commitCache);
  assert.ok(counts.show + counts.diffTree > spawnsAfterFirst, 'a new head is read');
});

test('without a cache, or for a ref that can move, every read hits git', async () => {
  const { counts, execFileImpl } = makeCounters();
  await localRead(execFileImpl, HEAD);
  const perRead = counts.show + counts.diffTree;
  await localRead(execFileImpl, HEAD);
  assert.equal(counts.show + counts.diffTree, perRead * 2);

  const commitCache = createImmutableCommitCache();
  await localRead(execFileImpl, 'main', commitCache);
  await localRead(execFileImpl, 'main', commitCache);
  assert.equal(commitCache.size, 0, 'only a 40-hex SHA is remembered');
});

test('a cached identity is a copy: a caller mutating it cannot poison the next poll', async () => {
  const { execFileImpl } = makeCounters();
  const commitCache = createImmutableCommitCache();
  const first = await localRead(execFileImpl, HEAD, commitCache);
  first.message = 'tampered';
  first.files.length = 0;
  const second = await localRead(execFileImpl, HEAD, commitCache);
  assert.equal(second.message, 'synthetic builder commit');
  assert.equal(second.files.length, 1);
});

test('the gh commit identity is cached per head and the comment read stays live', async () => {
  const reads = { commit: 0, comments: 0 };
  const execGhWithRetryImpl = async ({ args }) => {
    if (args.some(arg => arg.includes('/comments'))) { reads.comments++; return { stdout: '[]' }; }
    reads.commit++;
    return { stdout: JSON.stringify({ sha: HEAD, message: 'synthetic builder commit', authorLogin: 'dev' }) };
  };
  const commitCache = createImmutableCommitCache();
  const call = () => getHeadCloserCommitSuppression({
    repoPath: 'example/project', prNumber: 1, headSha: HEAD, commitCache,
    fetchVerifiedCommitFromLocalGitImpl: async () => null, execGhWithRetryImpl, logger: quiet,
  });
  const first = await call();
  const second = await call();
  assert.deepEqual(second, first);
  assert.equal(reads.commit, 1, 'identity read once');
  assert.equal(reads.comments, 2, 'attestation comments can change without the head, so they are read each time');
});

test('a failed local read is not remembered', async () => {
  let failing = true;
  const { execFileImpl: working } = makeCounters();
  const execFileImpl = async (bin, args) => {
    if (bin !== 'hq' && failing) throw Object.assign(new Error('unreadable'), { code: 1 });
    return working(bin, args);
  };
  const commitCache = createImmutableCommitCache();
  assert.equal(await localRead(execFileImpl, HEAD, commitCache), null);
  failing = false;
  assert.equal((await localRead(execFileImpl, HEAD, commitCache)).sha, HEAD);
});

test('vocabulary fatigue reads commit subjects once per head and re-reads on a new head', async () => {
  resetVocabularyFatigueCacheForTests();
  let reads = 0;
  let clock = 1_000;
  const subjects = ['fix alpha', 'fix beta', 'fix gamma'].map(subject => ({ subject, headline: subject }));
  const fetchCommitSubjectsImpl = async () => { reads++; return subjects; };
  const run = headSha => computeVocabularyFatigueFindingForPR({
    repoPath: 'example/project', prNumber: 1, headSha, fetchCommitSubjectsImpl, logger: quiet, now: () => clock,
  });
  const first = await run(HEAD);
  assert.deepEqual(await run(HEAD), first);
  assert.equal(reads, 1);
  await run(OTHER_HEAD);
  assert.equal(reads, 2);
  clock += 11 * 60_000;
  await run(HEAD);
  assert.equal(reads, 3, 'entries expire');

  // No head, no memo; a failed read is retried.
  await computeVocabularyFatigueFindingForPR({ repoPath: 'example/project', prNumber: 1,
    fetchCommitSubjectsImpl, logger: quiet });
  await computeVocabularyFatigueFindingForPR({ repoPath: 'example/project', prNumber: 1,
    fetchCommitSubjectsImpl, logger: quiet });
  assert.equal(reads, 5);
  let failures = 0;
  const failing = async () => { failures++; throw new Error('transient'); };
  for (let i = 0; i < 2; i++) {
    assert.equal(await computeVocabularyFatigueFindingForPR({ repoPath: 'example/project', prNumber: 2,
      headSha: HEAD, fetchCommitSubjectsImpl: failing, logger: quiet }), null);
  }
  assert.equal(failures, 2);
});

test('an unchanged TTM lane observation does not rewrite the row; a change does', () => {
  const db = new Database(':memory:');
  ensureReviewStateSchema(db);
  const observed = (overrides = {}) => observeTtmReviewLane(db, { repo: 'example/project', prNumber: 1,
    headSha: 'head-a', suppressed: true, reason: 'hammer-validated-head', status: 'pending',
    observedAt: '2026-01-01T00:00:00.000Z', ...overrides });
  const row = () => db.prepare('SELECT head_sha, review_suppressed, review_reason, observed_at FROM ttm_owner_state').get();
  observed();
  const before = db.totalChanges ?? null;
  observed({ observedAt: '2026-01-01T00:05:00.000Z' });
  assert.equal(row().observed_at, '2026-01-01T00:00:00.000Z', 'same head and lane: no write');
  if (before !== null) assert.equal(db.totalChanges, before);
  observed({ reason: 'active-closer-published-head', observedAt: '2026-01-01T00:10:00.000Z' });
  assert.equal(row().review_reason, 'active-closer-published-head');
  assert.equal(row().observed_at, '2026-01-01T00:10:00.000Z');
  observed({ headSha: 'head-b', observedAt: '2026-01-01T00:15:00.000Z' });
  assert.equal(row().head_sha, 'head-b');
});

test('the pause-root status file is not rewritten per PR within a minute, and recovers if removed', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'perfarwatch-pause-root-'));
  const statusPath = path.join(root, 'data', 'ticket-pipeline-pauses', 'daemon-root-status.json');
  const env = { HQ_ROOT: root };
  const write = (recordedAt, overrides = {}) => persistTicketPipelinePauseRootStatus(root,
    { env, recordedAt, pid: 111, ...overrides });
  const recorded = () => JSON.parse(readFileSync(statusPath, 'utf8')).recordedAt;
  try {
    write('2026-01-01T00:00:00.000Z');
    write('2026-01-01T00:00:05.000Z');
    write('2026-01-01T00:00:59.000Z');
    assert.equal(recorded(), '2026-01-01T00:00:00.000Z', 'an identical record inside the window is skipped');
    write('2026-01-01T00:01:00.000Z');
    assert.equal(recorded(), '2026-01-01T00:01:00.000Z', 'the record is refreshed once the window passes');
    write('2026-01-01T00:01:01.000Z', { pid: 222 });
    assert.equal(recorded(), '2026-01-01T00:01:01.000Z', 'a changed record is written immediately');
    rmSync(statusPath);
    write('2026-01-01T00:01:02.000Z', { pid: 222 });
    assert.ok(existsSync(statusPath), 'a removed file is recreated');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
