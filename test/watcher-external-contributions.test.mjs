import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGitHubPRSubjectAdapter } from '../src/adapters/subject/github-pr/index.mjs';
import { evaluateMergeEligibility } from '../src/ama/merge-eligibility.mjs';
import { openReviewStateDb } from '../src/review-state.mjs';
import { createPrTrustGate } from '../src/untrusted-pr-gate.mjs';
import { createExternalContributionHandler } from '../src/watcher-external-contributions.mjs';
import { externalContributionBlockReason, externalContributionsEnabled, isExternalContribution, routePR } from '../src/watcher-title-guardrails.mjs';

const repo = 'example-org/example-project';
const fleet = new Set(['build-app[bot]']);
const enabled = { externalContributions: { [repo.toUpperCase()]: true } };
const head = 'a'.repeat(40);
const routeOptions = { env: {}, topPath: '/dev/null', geminiReviewerMode: 'always-on' };

function fixture(t) {
  const rootDir = mkdtempSync(join(tmpdir(), 'external-contribution-'));
  let db = openReviewStateDb(rootDir);
  t.after(() => {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  });
  const pr = { number: 12, title: 'Fix a typo', state: 'open', draft: false,
    user: { login: 'contributor', type: 'User' }, author_association: 'MEMBER', labels: [],
    head: { sha: head, repo: { full_name: 'contributor/example-project' } } };
  const reviews = [], labels = [], comments = [];
  let event = null;
  const gateway = { rest: {
    pulls: { list: async () => ({ data: [pr] }), get: async () => ({ data: pr }) },
    repos: { getCollaboratorPermissionLevel: async ({ username }) => ({ data: { permission: username === 'maintainer' ? 'write' : 'read' } }) },
    issues: {
      getLabel: async () => ({}),
      listComments: async () => ({ data: comments.map((body, index) => ({ id: index + 1, body,
        user: { login: 'build-app[bot]', type: 'Bot' } })) }),
      addLabels: async ({ labels: names }) => { labels.push(...names); pr.labels.push(...names.map(name => ({ name }))); },
      createComment: async ({ body }) => { comments.push(body); return { data: { id: comments.length } }; },
    },
  } };
  const unexpectedExec = async () => { throw new Error('unexpected GitHub subprocess'); };
  function adapter(config = enabled) {
    const externalContributions = externalContributionsEnabled(config, repo) ? createExternalContributionHandler({
      db, rootDir, octokit: gateway, execFileImpl: unexpectedExec, fleetIdentities: fleet,
      spawnReviewer: async request => { reviews.push(request); return { ok: true, verdict: 'settled-success' }; },
      canReview: () => true, fetchLabelEvent: async () => event,
    }) : null;
    return createGitHubPRSubjectAdapter({ octokit: gateway, repos: [repo], rootDir, env: {},
      execFileImpl: unexpectedExec, externalContributions, prTrustGate: createPrTrustGate({ allowlist: fleet }) });
  }
  return { pr, adapter, labels, comments, reviews, query: () => db.prepare('SELECT * FROM external_contribution_routes').all(),
    restart({ lostDeliveryReceipt = false } = {}) {
      if (lostDeliveryReceipt) db.exec('DELETE FROM comment_deliveries');
      db.close();
      db = openReviewStateDb(rootDir);
    },
    request(actor, id, headSha = pr.head.sha) {
      if (!pr.labels.some(label => label.name === 'agent-review')) pr.labels.push({ name: 'agent-review' });
      event = { id, actor, actorType: 'User', headSha };
    },
  };
}

test('only configured fleet identities get fleet routing on an opted-in repository', () => {
  assert.equal(isExternalContribution({ author: { login: 'app/build-app' } }, fleet), false);
  assert.equal(isExternalContribution({ user: { login: 'build-app', type: 'User' } }, fleet), true);
  assert.equal(isExternalContribution({ user: { login: 'dependabot[bot]', type: 'Bot' } }, fleet), true);
});

test('fleet authors still use the malformed title guardrail with the setting on', async t => {
  const f = fixture(t);
  f.pr.user = { login: 'build-app[bot]', type: 'Bot' };
  f.pr.head.repo.full_name = repo;
  const adapter = f.adapter();
  const [ref] = await adapter.discoverSubjects();
  assert.ok(ref);
  const subject = await adapter.fetchState(ref);
  assert.equal(routePR(subject.title, subject, routeOptions), null);
  assert.deepEqual(f.labels, []);
  assert.deepEqual(f.comments, []);
});

test('external PR gets one welcome, even after a restart and a forged fleet title edit', async t => {
  const f = fixture(t);
  assert.deepEqual(await f.adapter().discoverSubjects(), []);
  assert.deepEqual(f.labels, ['external-contribution']);
  assert.match(f.comments[0], /A maintainer reviews outside contributions.*will not close or merge/);
  f.restart();
  f.pr.title = '[codex] Fix a typo';
  f.pr.head.repo.full_name = repo;
  assert.deepEqual(await f.adapter().discoverSubjects(), []);
  assert.equal(f.comments.length, 1);
  f.restart({ lostDeliveryReceipt: true });
  assert.deepEqual(await f.adapter().discoverSubjects(), []);
  assert.equal(f.comments.length, 1, 'recover an accepted GitHub comment when the local receipt was lost');
  assert.equal(f.reviews.length, 0);
  const state = await f.adapter().fetchState({ subjectExternalId: `${repo}#12` });
  assert.equal(state.externalContribution, true, 'durable reviewer refill also refuses this subject');
  assert.equal(state.builderClass, undefined);
  assert.deepEqual(f.query().map(row => [row.routing, row.merge_eligible]), [['external', 0]]);
});

test('setting off preserves title routing for same-repository authors and skips forks', async t => {
  const f = fixture(t);
  assert.deepEqual(await f.adapter({}).discoverSubjects(), []);
  f.pr.head.repo.full_name = repo;
  const adapter = f.adapter({ externalContributions: { [repo]: false } });
  const [ref] = await adapter.discoverSubjects();
  assert.ok(ref);
  assert.equal(routePR(f.pr.title, null, routeOptions), null);
  f.pr.title = '[codex] Fix a typo';
  assert.equal(routePR(f.pr.title, null, routeOptions).tag, 'codex');
  assert.deepEqual(f.comments, []);
  assert.deepEqual(f.labels, []);
});

test('only a maintainer can request advisory review, with two distinct applications per head across restarts', async t => {
  const f = fixture(t);
  f.request('contributor', 'untrusted');
  assert.deepEqual(await f.adapter().discoverSubjects(), []);
  assert.equal(f.reviews.length, 0);
  f.request('maintainer', 'old-head', 'b'.repeat(40));
  await f.adapter().discoverSubjects();
  assert.equal(f.reviews.length, 0);
  f.request('maintainer', 'first');
  await f.adapter().discoverSubjects();
  f.restart();
  await f.adapter().discoverSubjects();
  f.request('maintainer', 'second');
  await f.adapter().discoverSubjects();
  f.request('maintainer', 'over-cap');
  await f.adapter().discoverSubjects();
  assert.deepEqual(f.reviews.map(review => review.eventId), ['first', 'second']);
  assert.deepEqual(f.query().map(row => [row.routing, row.merge_eligible]), [['external', 0], ['advisory', 0], ['advisory', 0]]);
  const block = await externalContributionBlockReason(repo, 12, { config: enabled, fleetIdentities: fleet, env: {}, repoCredentialResolved: true,
    execFileImpl: async () => ({ stdout: JSON.stringify({ user: f.pr.user }) }) });
  assert.equal(block, 'external-contribution');
  const clean = { verdict: 'settled-success', candidateHead: head, validatedHead: head, reviewedHead: head,
    mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', prState: 'open', leaseHeld: true,
    branchProtectionRequired: false, labels: [],
    requiredChecks: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }] };
  assert.deepEqual(evaluateMergeEligibility(clean), { eligible: true, reasons: [] });
  assert.deepEqual(evaluateMergeEligibility({ ...clean, externalContributionBlock: block }),
    { eligible: false, reasons: ['external-contribution'] });
});
