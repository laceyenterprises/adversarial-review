import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { createGitHubPRSubjectAdapter } from '../src/adapters/subject/github-pr/index.mjs';
import { processFastMergePR } from '../src/fast-merge-processing.mjs';
import { createDurableReviewerCandidate, createDurableReviewerRefill } from '../src/watcher-reviewer-refill.mjs';
import { evaluateMergeEligibility } from '../src/ama/merge-eligibility.mjs';
import { ensureReviewStateSchema, openReviewStateDb } from '../src/review-state.mjs';
import { createPrTrustGate } from '../src/untrusted-pr-gate.mjs';
import { createExternalContributionHandler } from '../src/watcher-external-contributions.mjs';
import { fetchLinkedSpecContents } from '../src/prompt-context.mjs';
import { externalContributionBlockForPr, externalContributionBlockReason, externalContributionsEnabled, externalAuthorBlockReason, routePR } from '../src/watcher-title-guardrails.mjs';

const repo = 'example-org/example-project';
const fleet = new Set(['build-app[bot]']);
const enabled = { externalContributions: { [repo.toUpperCase()]: true } };
const head = 'a'.repeat(40);
const routeOptions = { env: {}, topPath: '/dev/null', geminiReviewerMode: 'always-on' };

function fixture(t) {
  const rootDir = mkdtempSync(join(tmpdir(), 'external-contribution-'));
  let db = openReviewStateDb(rootDir);
  ensureReviewStateSchema(db);
  t.after(() => {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  });
  const pr = { number: 12, title: 'Fix a typo', state: 'open', draft: false,
    user: { login: 'contributor', type: 'User' }, author_association: 'MEMBER', labels: [],
    head: { sha: head, repo: { full_name: 'contributor/example-project' } } };
  const reviews = [], labels = [], comments = [];
  let event = null, handler, identities = fleet, time = 0, account = 'codex';
  let launchError, labelError;
  const warnings = [];
  let liveReads = 0, timelineReads = 0;
  const gateway = { rest: {
    pulls: { list: async () => ({ data: [pr] }), get: async () => { liveReads++; return { data: pr }; } },
    repos: { getCollaboratorPermissionLevel: async ({ username }) => ({ data: { permission: username === 'maintainer' ? 'write' : 'read' } }) },
    issues: {
      getLabel: async () => ({}),
      listComments: async () => ({ data: comments.map((body, index) => ({ id: index + 1, body,
        user: { login: 'build-app[bot]', type: 'Bot' } })) }),
      addLabels: async ({ labels: names }) => { if (labelError) throw labelError; labels.push(...names); pr.labels.push(...names.map(name => ({ name }))); },
      createComment: async ({ body }) => { comments.push(body); return { data: { id: comments.length } }; },
    },
  } };
  const unexpectedExec = async () => { throw new Error('unexpected GitHub subprocess'); };
  function adapter(config = enabled) {
    if (externalContributionsEnabled(config, repo)) handler ??= createExternalContributionHandler({
      db, rootDir, octokit: gateway, execFileImpl: unexpectedExec, resolveFleetIdentities: () => identities, now: () => time,
      spawnReviewer: async request => {
        reviews.push(request);
        if (launchError) throw launchError;
      },
      logger: { warn: message => warnings.push(message) },
      fetchLabelEvent: async () => { timelineReads++; return event; },
    });
    const externalContributions = externalContributionsEnabled(config, repo) ? {
      classifyAuthor: handler.classifyAuthor,
      observe: snapshot => handler.observe(snapshot, { canReview: () => true, reviewAccount: async () => account }),
    } : null;
    return createGitHubPRSubjectAdapter({ octokit: gateway, repos: [repo], rootDir, env: {},
      execFileImpl: unexpectedExec, externalContributions, prTrustGate: createPrTrustGate({ allowlist: fleet }) });
  }
  return { pr, adapter, labels, comments, reviews, warnings, get db() { return db; },
    reads: () => [liveReads, timelineReads],
    advance: ms => { time += ms; },
    setIdentities: value => { identities = value; },
    setAccount: value => { account = value; },
    failLabel: error => { labelError = error; },
    failLaunch: error => { launchError = error; },
    query: () => db.prepare('SELECT * FROM external_contribution_routes').all(),
    restart({ lostDeliveryReceipt = false } = {}) {
      if (lostDeliveryReceipt) db.exec('DELETE FROM comment_deliveries');
      db.close();
      handler = null;
      db = openReviewStateDb(rootDir);
    },
    request(actor, id, headSha = pr.head.sha) {
      if (!pr.labels.some(label => label.name === 'agent-review')) pr.labels.push({ name: 'agent-review' });
      event = { id, actor, actorType: 'User', headSha };
      pr.updated_at = String(id);
    },
  };
}

test('only configured fleet identities get fleet routing on an opted-in repository', () => {
  assert.equal(externalAuthorBlockReason({ author: { login: 'app/build-app' } }, fleet), null);
  assert.equal(externalAuthorBlockReason({ user: { login: 'build-app', type: 'User' } }, fleet), 'external-contribution');
  assert.equal(externalAuthorBlockReason({ user: { login: 'dependabot[bot]', type: 'Bot' } }, fleet), 'external-contribution');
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

test('settled intake skips repeat writes and respects label removal across a restart and head change', async t => {
  const f = fixture(t);
  await f.adapter().discoverSubjects();
  f.db.exec(`CREATE TRIGGER reject_duplicate_external_insert BEFORE INSERT ON external_contribution_routes
    WHEN EXISTS (SELECT 1 FROM external_contribution_routes
      WHERE repo = NEW.repo AND pr_number = NEW.pr_number AND head_sha = NEW.head_sha AND event_id = NEW.event_id)
    BEGIN SELECT RAISE(ABORT, 'duplicate route insert'); END`);
  f.pr.labels = [];
  await f.adapter().discoverSubjects();
  f.restart();
  await f.adapter().discoverSubjects();
  f.pr.head.sha = 'b'.repeat(40);
  await f.adapter().discoverSubjects();
  assert.deepEqual(f.warnings, []);
  assert.deepEqual(f.labels, ['external-contribution']);
  assert.equal(f.comments.length, 1);
  assert.deepEqual(f.query().map(row => row.head_sha).sort(), [head, f.pr.head.sha]);
});

test('invalid external configuration defers closure before GitHub access', async () => {
  const reason = 'external-contribution-config-unavailable';
  for (const config of [null, [], { externalContributions: 'invalid' }]) {
    assert.equal(externalContributionBlockForPr(repo, {}, { config }), reason);
    let calls = 0;
    assert.equal(await externalContributionBlockReason(repo, 12, { config,
      execFileImpl: async () => { calls++; } }), reason);
    assert.equal(calls, 0);
  }
  assert.equal(await externalContributionBlockReason(repo, 12, { config: {} }), null);
});

test('fleet-authored external advisory comments cannot select governing docs', async () => {
  const author = { login: 'build-app[bot]', __typename: 'Bot' };
  const fetched = [];
  await fetchLinkedSpecContents(repo, 12, {
    prContext: { headRefOid: head, comments: [
      { body: '## Advisory review for an external contribution\n\nSee docs/untrusted.md', author },
      { body: 'See docs/governing.md', author },
    ] },
    trustedIdentityAllowlist: fleet,
    execFileImpl: async (_command, args) => {
      fetched.push(args[1]);
      return { stdout: '' };
    },
  });
  assert.deepEqual(fetched, [`repos/${repo}/contents/docs/governing.md?ref=${head}`]);
});

test('failed advisory launch delivers one failure notice without replaying its reservation', async t => {
  const f = fixture(t);
  f.failLaunch(new Error('fixture launch failure'));
  f.request('maintainer', 'first');
  await f.adapter().discoverSubjects();
  await setImmediate();
  assert.match(f.warnings[0], /#12, event first: fixture launch failure/);
  assert.match(f.comments[1], /The advisory review could not complete/);
  f.restart();
  await f.adapter().discoverSubjects();
  assert.equal(f.comments.length, 2);
  assert.equal(f.reviews.length, 1);
  assert.deepEqual(f.query().map(row => row.routing), ['external', 'advisory']);
  f.request('maintainer', 'second');
  await f.adapter().discoverSubjects();
  await setImmediate();
  assert.equal(f.comments.length, 3);
  assert.match(f.comments[1], /external-advisory-first@/);
  assert.match(f.comments[2], /external-advisory-second@/);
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

test('missing fleet identity evidence defers intake and fast merge until the registry recovers', async t => {
  const f = fixture(t);
  f.pr.user = { login: 'build-app[bot]', type: 'Bot' };
  f.pr.head.repo.full_name = repo;
  f.setIdentities(new Set());
  assert.deepEqual(await f.adapter().discoverSubjects(), []);
  assert.deepEqual(f.labels, []);
  assert.deepEqual(f.comments, []);
  assert.deepEqual(f.query(), []);
  const ref = { subjectExternalId: `${repo}#12` };
  assert.equal((await f.adapter().fetchState(ref)).externalAuthorBlock, 'external-author-unverified');

  f.db.prepare(`INSERT INTO reviewed_prs (repo, pr_number, reviewed_at, reviewer, pr_state, review_status)
    VALUES (?, 12, '2026-12-21', 'codex', 'fast_merge_skipped', 'fast_merge_skipped')`).run(repo);
  const result = await processFastMergePR({
    db: f.db, repo, prNumber: 12, authorizedHeadSha: head, env: {},
    ghClient: async () => assert.fail('Fast merge must defer before transport'),
    readExternalAuthorBlock: (repository, prNumber) => externalContributionBlockReason(repository, prNumber, {
      config: enabled, fleetIdentities: new Set(), env: {}, repoCredentialResolved: true,
      execFileImpl: async () => ({ stdout: JSON.stringify({ user: f.pr.user }) }),
    }),
  });
  assert.deepEqual(result, { status: 'skipped_still_pending', reason: 'external-author-unverified' });
  const row = f.db.prepare('SELECT pr_state, review_status, failure_message FROM reviewed_prs').get();
  assert.deepEqual(row, { pr_state: 'fast_merge_skipped', review_status: 'fast_merge_skipped', failure_message: null });

  f.setIdentities(fleet);
  assert.equal((await f.adapter().discoverSubjects()).length, 1);
  assert.equal((await f.adapter().fetchState(ref)).externalAuthorBlock, null);
});

test('an unchanged head and label observation skips both advisory reads until the probe interval expires', async t => {
  const f = fixture(t);
  f.request('maintainer', 'first');
  await f.adapter().discoverSubjects();
  assert.deepEqual(f.reads(), [1, 1]);
  f.advance(5 * 60_000);
  await f.adapter().discoverSubjects();
  assert.deepEqual(f.reads(), [1, 1]);
  f.advance(10 * 60_000);
  await f.adapter().discoverSubjects();
  assert.deepEqual(f.reads(), [2, 2]);
  assert.equal(f.reviews.length, 1);
  f.request('maintainer', 'second');
  await f.adapter().discoverSubjects();
  assert.deepEqual(f.reads(), [3, 3]);
  assert.deepEqual(f.reviews.map(review => review.eventId), ['first', 'second']);
});

test('quota deferral preserves the label event and per-head budget', async t => {
  const f = fixture(t);
  f.setAccount(null);
  f.request('maintainer', 'first');
  await f.adapter().discoverSubjects();
  assert.deepEqual(f.reviews, []);
  assert.deepEqual(f.query().map(row => row.routing), ['external']);
  f.setAccount('codex-corp');
  f.advance(15 * 60_000);
  await f.adapter().discoverSubjects();
  assert.equal(f.reviews[0].codexBrokerProvider, 'codex-corp');
  assert.deepEqual(f.query().map(row => row.routing), ['external', 'advisory']);
});

test('durable refill holds a confirmed external row and retries an unverified author', async t => {
  const f = fixture(t);
  f.db.prepare(`INSERT INTO reviewed_prs (repo, pr_number, revision_ref, reviewed_at, reviewer, review_status)
    VALUES (?, 12, ?, '2026-12-21', 'codex', 'pending')`).run(repo, head);
  const refill = createDurableReviewerRefill({ db: f.db, createCandidate: row => createDurableReviewerCandidate(row, {
    subjectAdapter: { fetchState: ref => f.adapter().fetchState(ref) },
    context: { hasPriorPostedReview: () => false },
    processSubject: () => assert.fail('The author refusal must precede fleet admission'),
  }) });
  f.setIdentities(new Set());
  const [unverified] = refill.refill([]);
  assert.equal((await unverified.run()).reason, 'external-author-unverified');
  refill.onSettled(unverified);
  f.setIdentities(fleet);
  const [external] = refill.refill([]);
  assert.equal((await external.run()).reason, 'external-contribution');
  refill.onSettled(external);
  assert.deepEqual(refill.refill([]), []);
});

test('first intake retries a transient label write across restart', async t => {
  const f = fixture(t);
  f.failLabel(new Error('temporary label failure'));
  await f.adapter().discoverSubjects();
  assert.deepEqual(f.query(), []);
  f.restart();
  f.failLabel(null);
  await f.adapter().discoverSubjects();
  assert.deepEqual(f.labels, ['external-contribution']);
  assert.equal(f.query().length, 1);
});
