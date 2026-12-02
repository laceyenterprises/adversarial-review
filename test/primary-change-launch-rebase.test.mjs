import './helpers/load-aware-timeout-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkPrimaryChange, fetchPrimaryChange } from '../src/ama/primary-change.mjs';
import { createHistoryReader } from '../src/ama/history-reader.mjs';

const sha = digit => digit.repeat(40);
const fork = sha('0'), base = sha('1'), launch = sha('2'), firstPush = sha('3');
const builderReplay = sha('4'), pushReplay = sha('5'), head = sha('6');
const hammer = 'the-hammer-lacey[bot]';
const codex = 'fixture-codex[bot]';
const repo = 'fixture/repo';
const file = { filename: 'src/builder.mjs', status: 'added', additions: 1, deletions: 0, patch: '@@ -0,0 +1 @@\n+builderChange();' };
const commit = (sha, parent, message, author, committer = author) => ({
  sha, parents: [{ sha: parent }], author: { login: author }, committer: { login: committer },
  commit: { message, author: { name: author, email: `${author}@users.noreply.github.com`, date: '2026-01-01T00:00:00Z' } },
});
const pushed = (from, to, login = hammer) => ({ user: { login },
  body: `<!-- hq:ham-pushed-head -->\nHAM-Base-Head: ${from}\nHAM-Pushed-Head: ${to}\nHAM-CI-Validated: false` });

function fixture(t, { stage = 'rebased', proof = 'valid', alteration, claimReversal = false } = {}) {
  const rootDir = mkdtempSync(join(tmpdir(), 'primary-launch-rebase-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const directory = join(rootDir, 'data/follow-up-jobs/ama-closer-dispatches');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'fixture__repo-pr-1-launch.json'), JSON.stringify({
    repo, prNumber: 1, workerClass: 'hammer', dispatchedAt: '2026-01-01T00:00:00Z', targetRemediationSha: launch,
  }));

  const builder = commit(launch, fork, 'Builder change', codex);
  const originalPush = commit(firstPush, launch, 'First repair', hammer, alteration === 'committer' ? codex : hammer);
  const replay = commit(builderReplay, base, 'Builder change', alteration === 'author' ? hammer : codex, hammer);
  const replayedPush = commit(pushReplay, builderReplay, 'First repair', hammer,
    alteration === 'lost-committer' ? codex : hammer);
  const tagged = commit(head, stage === 'direct' ? builderReplay : pushReplay,
    (alteration === 'lost-committer' ? 'Final repair' : 'Final repair\n\nWorker-Class: hammer\nWorker-Ticket: HAM')
    + (claimReversal ? `\nReviewed-Head: ${launch}\nReversal-Authorized-By: PRR_original finding=1` : ''), hammer);
  const comments = [
    ...(proof === 'missing-first' ? [] : [pushed(launch, firstPush)]),
    ...(proof === 'missing' ? [] : [pushed(firstPush, proof === 'mismatched' ? sha('f') : pushReplay,
      proof === 'forged' ? codex : hammer)]),
  ];
  const commits = {
    launch: [builder], first: [builder, originalPush], direct: [replay, tagged], rebased: [replay, replayedPush, tagged],
  }[stage];
  const current = commits.at(-1).sha;
  const liveBase = ['direct', 'rebased'].includes(stage) ? base : fork;
  const compare = (commits, base, status = 'ahead') => ({
    status, commits, total_commits: commits.length, merge_base_commit: { sha: base }, files: [file], filesComplete: true,
  });
  const paths = {
    [`pulls/1`]: { head: { sha: current }, base: { sha: liveBase } },
    [`compare/${liveBase}...${current}`]: compare(commits, liveBase),
    [`compare/${base}...${firstPush}`]: compare([builder, originalPush], fork, 'diverged'),
    [`compare/${fork}...${base}`]: compare([], fork),
    [`compare/${base}...${builderReplay}`]: compare([replay], base),
    [`compare/${base}...${pushReplay}`]: compare([replay, replayedPush], base),
    [`compare/${fork}...${launch}`]: compare([builder], fork),
    ...(claimReversal && {
      [`compare/${base}...${head}`]: { ...compare(commits, base), files: [] },
      [`commits/${head}`]: tagged,
      'pulls/1/reviews?per_page=100': [],
    }),
    'issues/1/comments?per_page=100&page=1': comments,
  };
  const get = async path => {
    const result = paths[path.slice(`repos/${repo}/`.length)];
    assert.ok(result, `unexpected history read ${path}`);
    return result;
  };
  get.exactFileChanges = async (_repo, _from, to) => [{
    path: [launch, builderReplay].includes(to) ? file.filename : 'src/repair.mjs',
    a: null, b: { mode: '100644', type: 'blob', sha: to === builderReplay && alteration === 'content' ? sha('e') : sha('d') },
  }];
  return {
    current,
    read: () => fetchPrimaryChange({ repo, prNumber: 1, headSha: current, builderHead: launch, rootDir, get },
      { fetchCiCostImpl: async () => ({ headSha: current, ok: true }) }),
  };
}

test('launch replay refuses a lost Hammer classification even when a later untagged repair remains', async t => {
  const evidence = await fixture(t, { alteration: 'lost-committer' }).read();
  assert.equal(evidence.hasHammerCommits, null);
  assert.equal(evidence.reason, 'untagged hammer launch is outside builder history');
});

test('fresh launch-proof readers reuse immutable tree checkpoints while reading comments live', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'launch-proof-cache-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const counts = { tree: 0, comments: 0 };
  const reader = () => createHistoryReader({
    progress: { rootDir, repo, prNumber: 1, headSha: head },
    execGhWithRetryImpl: async ({ args }) => {
      const path = args[1];
      if (path === `repos/${repo}/issues/1/comments?per_page=100&page=1`) {
        counts.comments++;
        return { stdout: JSON.stringify([{ id: counts.comments }]) };
      }
      assert.ok([fork, launch].some(ref => path === `repos/${repo}/git/trees/${ref}`), path);
      counts.tree++;
      return { stdout: JSON.stringify({ truncated: false, tree: path.endsWith(fork) ? [] : [
        { path: 'builder.mjs', mode: '100644', type: 'blob', sha: sha('d') },
      ] }) };
    },
  });
  const first = reader();
  const original = await first.exactFileChanges(repo, fork, launch);
  assert.equal(original.length, 1);
  assert.deepEqual(await first(`repos/${repo}/issues/1/comments?per_page=100&page=1`), [{ id: 1 }]);
  const next = reader();
  assert.deepEqual(await next.exactFileChanges(repo, fork, launch), original);
  assert.deepEqual(await next(`repos/${repo}/issues/1/comments?per_page=100&page=1`), [{ id: 2 }]);
  assert.deepEqual(counts, { tree: 2, comments: 2 });
});

test('a proved launch replay cannot supply original reversal authority', async t => {
  const { read, current } = fixture(t, { claimReversal: true });
  const evidence = await read();
  assert.equal(evidence.primaryHead, builderReplay);
  assert.deepEqual(evidence.rejectedReversalAuthorizations?.map(entry => entry.reason), ['review-not-on-this-pull-request']);
  assert.equal(checkPrimaryChange(evidence, current).reason, 'primary-change-reverted');
});

test('native primary-change history retains the launch, first publication and proven replay boundary', async t => {
  const launchEvidence = await fixture(t, { stage: 'launch' }).read();
  assert.equal(launchEvidence.hasHammerCommits, false);

  for (const [stage, primary] of [['first', launch], ['direct', builderReplay], ['rebased', builderReplay]]) {
    const { read, current } = fixture(t, { stage });
    const evidence = await read();
    assert.equal(evidence.primaryHead, primary, JSON.stringify(evidence));
    if (stage !== 'direct') assert.equal(evidence.builderBoundary, launch);
    assert.equal(checkPrimaryChange(evidence, current).ok, true);
    assert.equal(checkPrimaryChange({ ...evidence, finalFiles: [] }, current).reason, 'primary-change-reverted');
  }
});

for (const options of [{ proof: 'missing' }, { proof: 'mismatched' }, { proof: 'missing-first' },
  { proof: 'forged' }, { alteration: 'content' }, { alteration: 'author' }, { alteration: 'committer' }]) {
  test(`native primary-change history refuses an unproved replay (${Object.values(options)[0]})`, async t => {
    const evidence = await fixture(t, options).read();
    assert.equal(evidence.hasHammerCommits, null);
    assert.equal(evidence.reason, 'untagged hammer launch is outside builder history');
  });
}
