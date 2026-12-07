import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { persistTicketPipelinePauseRootStatus } from '../src/adapters/operator/linear-triage/index.mjs';
import Database from 'better-sqlite3';
import {
  createImmutableCommitCache,
  fetchVerifiedCommitFromLocalGit,
  getHeadCloserCommitSuppression,
} from '../src/head-closer-commit-suppression.mjs';
import { restoreHammerOwnedReview } from '../src/closer-head-rereview-decline.mjs';
import { fetchPullRequestCommitSubjects } from '../src/github-api.mjs';
import {
  computeVocabularyFatigueFindingForPR,
  resetVocabularyFatigueCacheForTests,
} from '../src/vocabulary-fatigue.mjs';
import { observeTtmReviewLane } from '../src/ttm-owner.mjs';
import { ensureReviewStateSchema } from '../src/review-state.mjs';

const HEAD = 'a'.repeat(40);
const OTHER_HEAD = 'b'.repeat(40);
const BASE = 'c'.repeat(40);
const OTHER_BASE = 'd'.repeat(40);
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

test('remote provenance changes at the same head preserve a queued review', async (t) => {
  const db = new Database(':memory:');
  t.after(() => db.close());
  ensureReviewStateSchema(db);
  const repoPath = 'example/project';
  const prNumber = 1;
  const requestedAt = '2026-01-01T00:00:00.000Z';
  db.prepare(`INSERT INTO reviewed_prs
    (repo, pr_number, pr_state, review_status, reviewer, reviewed_at, posted_at, reviewer_head_sha, rereview_requested_at)
    VALUES (?, ?, 'open', 'pending', 'codex', ?, ?, ?, ?)`)
    .run(repoPath, prNumber, requestedAt, requestedAt, OTHER_HEAD, requestedAt);
  const readRow = () => db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?')
    .get(repoPath, prNumber);
  const reads = { commit: 0, comments: 0 };
  let authorLogin = 'the-hammer-lacey[bot]';
  let committerLogin = 'web-flow';
  let verified = true;
  const execGhWithRetryImpl = async ({ args }) => {
    if (args.some(arg => arg.includes('/comments'))) { reads.comments++; return { stdout: '[]' }; }
    reads.commit++;
    return { stdout: JSON.stringify({
      sha: HEAD, message: 'Close review\n\nClosed-By: hammer (adversarial-pipe-mode)',
      authorLogin, committerLogin, commit: { verification: { verified, reason: verified ? 'valid' : 'unknown_key' } },
    }) };
  };
  const commitCache = createImmutableCommitCache();
  const readSuppression = () => getHeadCloserCommitSuppression({
    repoPath, prNumber, headSha: HEAD, commitCache,
    activeHammerPublicationImpl: async () => null, readPrTenureImpl: () => null,
    fetchVerifiedCommitFromLocalGitImpl: async () => null, execGhWithRetryImpl, logger: quiet,
  });
  assert.equal((await readSuppression()).reason, 'closer-commit-trailer');
  const refreshQueuedReview = async () => {
    if ((await readSuppression()).suppressed) {
      restoreHammerOwnedReview({ db, repoPath, prNumber, reviewRow: readRow(),
        headSha: HEAD, reviewedHeadSha: OTHER_HEAD });
    }
    assert.equal(readRow().review_status, 'pending');
    assert.equal(readRow().rereview_requested_at, requestedAt);
  };
  verified = false;
  await refreshQueuedReview();
  verified = true;
  authorLogin = null;
  committerLogin = null;
  await refreshQueuedReview();
  assert.deepEqual(reads, { commit: 3, comments: 2 });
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
  commitCache.values().next().value.at = 0;
  failing = true;
  assert.equal(await localRead(execFileImpl, HEAD, commitCache), null);
  assert.equal(commitCache.size, 0, 'a failed refresh removes the expired entry');
});

test('local closer-commit identity evicts the least recently used SHA under churn', async () => {
  const { counts, execFileImpl } = makeCounters();
  const commitCache = createImmutableCommitCache();
  for (let i = 0; i < 512; i++) {
    await localRead(execFileImpl, i.toString(16).padStart(40, '0'), commitCache);
  }
  const hot = '0'.repeat(40);
  const cold = '0'.repeat(39) + '1';
  await localRead(execFileImpl, hot, commitCache);
  await localRead(execFileImpl, HEAD, commitCache);
  const reads = counts.show;
  await localRead(execFileImpl, hot, commitCache);
  assert.equal(counts.show, reads, 'a recently used SHA stays cached at capacity');
  await localRead(execFileImpl, cold, commitCache);
  assert.ok(counts.show > reads, 'the least recently used SHA is fetched again');
});

test('vocabulary fatigue reuses a positive advisory only for the same commit window', async () => {
  resetVocabularyFatigueCacheForTests();
  let reads = 0;
  let clock = 1_000;
  const subjects = ['fix alpha', 'fix beta', 'fix gamma', 'add delta', 'remove epsilon'];
  let observed = { headSha: HEAD, baseSha: BASE, subjects };
  const fetchCommitSubjectsImpl = async (_repo, _pr, { includeRevisions }) => {
    reads++;
    return includeRevisions ? observed : observed.subjects;
  };
  const run = (headSha, baseSha) => computeVocabularyFatigueFindingForPR({
    repoPath: 'example/project', prNumber: 1, headSha, baseSha, fetchCommitSubjectsImpl, logger: quiet, now: () => clock,
  });
  observed = { ...observed, headSha: OTHER_HEAD };
  assert.equal(await run(HEAD, BASE), null, 'a revision change during the fetch is ignored');
  observed = { ...observed, headSha: HEAD, baseSha: OTHER_BASE };
  assert.equal(await run(HEAD, BASE), null, 'a base change during the fetch is ignored');
  observed = { ...observed, baseSha: BASE };
  const first = await run(HEAD, BASE);
  assert.equal(first?.stem, 'fix');
  assert.equal(first.count, 3);
  assert.equal(first.window, 5);
  assert.deepEqual(await run(HEAD, BASE), first);
  assert.equal(reads, 3);
  observed = { ...observed, baseSha: OTHER_BASE, subjects: ['add a', 'add b', 'add c', 'add d', 'remove e'] };
  assert.equal((await run(HEAD, OTHER_BASE))?.stem, 'add');
  assert.equal(reads, 4, 'a new base is read at the same head');
  observed = { ...observed, headSha: OTHER_HEAD };
  await run(OTHER_HEAD, OTHER_BASE);
  assert.equal(reads, 5);
  clock += 11 * 60_000;
  observed = { headSha: HEAD, baseSha: BASE, subjects };
  assert.deepEqual(await run(HEAD, BASE), first);
  assert.equal(reads, 6, 'entries expire');

  // Reads without a complete revision pair and failed reads are retried.
  await run(HEAD);
  await run(HEAD);
  await computeVocabularyFatigueFindingForPR({ repoPath: 'example/project', prNumber: 1,
    fetchCommitSubjectsImpl, logger: quiet });
  await computeVocabularyFatigueFindingForPR({ repoPath: 'example/project', prNumber: 1,
    fetchCommitSubjectsImpl, logger: quiet });
  assert.equal(reads, 10);
  let failures = 0;
  const failing = async () => { failures++; throw new Error('transient'); };
  for (let i = 0; i < 2; i++) {
    assert.equal(await computeVocabularyFatigueFindingForPR({ repoPath: 'example/project', prNumber: 2,
      headSha: HEAD, baseSha: BASE, fetchCommitSubjectsImpl: failing, logger: quiet }), null);
  }
  assert.equal(failures, 2);
});

test('vocabulary fatigue evicts the least recently used window under churn', async () => {
  resetVocabularyFatigueCacheForTests();
  let reads = 0;
  const fetchCommitSubjectsImpl = async () => {
    reads++;
    return { headSha: HEAD, baseSha: BASE, subjects: [] };
  };
  const run = prNumber => computeVocabularyFatigueFindingForPR({
    repoPath: 'example/project', prNumber, headSha: HEAD, baseSha: BASE,
    fetchCommitSubjectsImpl, logger: quiet, now: () => 1_000,
  });
  for (let pr = 1; pr <= 256; pr++) await run(pr);
  await run(1);
  await run(257);
  await run(1);
  assert.equal(reads, 257, 'a recently used window stays cached at capacity');
  await run(2);
  assert.equal(reads, 258, 'the least recently used window is fetched again');
});

test('an expired vocabulary-fatigue window frees capacity when revisions mismatch', async () => {
  resetVocabularyFatigueCacheForTests();
  let clock = 1_000;
  let reads = 0;
  let observedHead = HEAD;
  const fetchCommitSubjectsImpl = async () => {
    reads++;
    return { headSha: observedHead, baseSha: BASE, subjects: [] };
  };
  const run = prNumber => computeVocabularyFatigueFindingForPR({
    repoPath: 'example/project', prNumber, headSha: HEAD, baseSha: BASE,
    fetchCommitSubjectsImpl, logger: quiet, now: () => clock,
  });
  await run(1);
  clock += 5 * 60_000;
  for (let pr = 2; pr <= 256; pr++) await run(pr);
  await run(1); // Promote this entry while it is still live.
  clock += 5 * 60_000;
  observedHead = OTHER_HEAD;
  assert.equal(await run(1), null);
  observedHead = HEAD;
  await run(257);
  await run(2);
  assert.equal(reads, 258, 'the mismatched refresh freed a slot for the new window');
});

test('the commit-subject request returns the revisions from the same GraphQL response', async () => {
  const result = await fetchPullRequestCommitSubjects('example/project', 1, {
    includeRevisions: true,
    recordApiCallImpl: () => {},
    execFileImpl: async (_command, args) => {
      const query = args.find(arg => arg.startsWith('query='));
      assert.match(query, /headRefOid\s+baseRefOid\s+commits/);
      return { stdout: JSON.stringify({ data: { repository: { pullRequest: {
        headRefOid: HEAD, baseRefOid: BASE, commits: { nodes: [{ commit: { messageHeadline: 'fix alpha' } }] },
      } } } }) };
    },
  });
  assert.deepEqual(result, { headSha: HEAD, baseSha: BASE, subjects: ['fix alpha'] });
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

test('the pause-root status file skips identical writes and repairs replacement within a minute', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'perfarwatch-pause-root-'));
  const statusPath = path.join(root, 'data', 'ticket-pipeline-pauses', 'daemon-root-status.json');
  const env = { HQ_ROOT: root };
  const write = (recordedAt, overrides = {}) => persistTicketPipelinePauseRootStatus(root,
    { env, recordedAt, pid: 111, ...overrides });
  const readStatus = () => JSON.parse(readFileSync(statusPath, 'utf8'));
  const recorded = () => readStatus().recordedAt;
  try {
    write('2026-01-01T00:00:00.000Z');
    write('2026-01-01T00:00:05.000Z');
    assert.deepEqual(write('2026-01-01T00:00:59.000Z'), { filePath: statusPath, record: readStatus() });
    assert.equal(recorded(), '2026-01-01T00:00:00.000Z', 'an identical record inside the window is skipped');
    assert.deepEqual(write('2026-01-01T00:01:00.000Z'), { filePath: statusPath, record: readStatus() });
    assert.equal(recorded(), '2026-01-01T00:01:00.000Z', 'the record is refreshed once the window passes');
    write('2026-01-01T00:01:01.000Z', { pid: 222 });
    assert.equal(recorded(), '2026-01-01T00:01:01.000Z', 'a changed record is written immediately');
    const watcherStatus = readStatus();
    const watcherRoot = watcherStatus.pauseRootDir;
    const reviewerRoot = path.join(root, 'reviewer');
    writeFileSync(statusPath, JSON.stringify({ ...watcherStatus, pid: 333,
      recordedAt: '2026-01-01T00:01:02.000Z', pauseRootDir: reviewerRoot,
      env: { ...watcherStatus.env, ADVERSARIAL_TICKET_PIPELINE_ROOT: reviewerRoot } }));
    write('2026-01-01T00:01:03.000Z', { pid: 222 });
    assert.equal(readStatus().pauseRootDir, watcherRoot, 'restore the watcher root after another process writes');
    writeFileSync(statusPath, '{');
    write('2026-01-01T00:01:04.000Z', { pid: 222 });
    assert.equal(readStatus().pauseRootDir, watcherRoot, 'restore the watcher root after an invalid write');
    rmSync(statusPath);
    write('2026-01-01T00:01:05.000Z', { pid: 222 });
    assert.ok(existsSync(statusPath), 'a removed file is recreated');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
