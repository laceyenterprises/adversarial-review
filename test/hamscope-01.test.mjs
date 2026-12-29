import './helpers/dispatch-read-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { editPlanExitCode, main } from '../bin/hammer-edit-plan.mjs';
import { fetchHammerReview } from '../src/github-api.mjs';
import { checkHammerEditPlan } from '../src/ama/hammer-edit-plan.mjs';
import { HAMMER_INFRASTRUCTURE_OUTCOMES } from '../src/ama/hammer-stop-origin.mjs';
import { assertFindingDisputeOwner } from '../src/ama/finding-dispute-owner.mjs';
import { amaAllAuthoritativeReviewerLogins } from '../src/ama/reviewer-authority.mjs';
import { openReviewStateDb, ensureReviewStateSchema } from '../src/review-state.mjs';
import { beginReviewerPass } from '../src/reviewer-pass-tokens.mjs';
import { updateReviewerPassBodyCapture } from '../src/review-body-capture.mjs';
import { captureReadyFindings, findingBacklogAlert, summarizeFindingBacklog } from '../src/findings-backlog.mjs';
import { createHash } from 'node:crypto';

const head = 'a'.repeat(40), repo = 'sample/service';
const body = `## Blocking Issues
- None.
## Non-blocking Issues
- **Keep routing simple**
  - **File:** \`src/router.mjs\`
  - **Lines:** 2
  - **Problem:** The routing table can be simplified.
## Verdict
Comment only
`;
const review = { id: 1, node_id: 'PRR_synthetic', state: 'COMMENTED', commit_id: head,
  user: { login: amaAllAuthoritativeReviewerLogins()[0] }, body };
const plan = { reviewedHead: head, kind: 'non-blocking', findingNumber: 1,
  editKind: 'author-lines', path: 'src/router.mjs', startLine: 2, endLine: 2 };
const deferPlan = { reviewedHead: head, kind: 'non-blocking', findingNumber: 1,
  editKind: 'defer', reason: 'The routing table cannot be simplified safely in this commit.' };
const proxy = 'http://127.0.0.1:12345';
function refuseDirectConnect() {
  throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect EPERM'), {
    code: 'EPERM', syscall: 'connect',
  }) });
}

function fixture(t) {
  const rootDir = mkdtempSync(join(tmpdir(), 'hamscope-'));
  const db = openReviewStateDb(rootDir);
  ensureReviewStateSchema(db);
  t.after(() => { db.close(); rmSync(rootDir, { recursive: true, force: true }); });
  db.prepare(`INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,pr_state,revision_ref)
    VALUES (?,7,'2026-01-01','codex','open',?)`).run(repo, head);
  const key = { repo, prNumber: 7, attemptNumber: 1, passKind: 'first-pass' };
  const pass = beginReviewerPass(rootDir, { ...key, reviewerClass: 'codex', headSha: head });
  updateReviewerPassBodyCapture(rootDir, { ...key, bodyMd: body, verdict: 'comment-only' });
  db.prepare("UPDATE reviewer_passes SET gh_comment_id='1',body_captured_at='2026-01-01' WHERE pass_id=?")
    .run(pass.pass_id);
  const planFile = join(rootDir, 'plan.json');
  const authorFile = join(rootDir, 'router.mjs');
  writeFileSync(planFile, JSON.stringify(deferPlan));
  writeFileSync(authorFile, 'const routes = new Map();\n');
  return { rootDir, db, planFile, authorFile };
}

test('an unfixable advisory finding is deferred durably through the backlog with no author edit', async t => {
  const { rootDir, db, planFile, authorFile } = fixture(t);
  const before = readFileSync(authorFile, 'utf8');
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await main([repo, '7', '1', planFile], {
      rootDir, env: { HAM_REVIEWED_SHA: head }, readReviewImpl: async () => review,
      loadPolicy: () => ({ strictNonBlockingRemediation: false }),
    });
    assert.equal(result.action, 'defer');
    assert.equal(result.backlogRecorded, true);
    assert.match(result.reason, /^Deferred to findings backlog: [^\r\n]+$/);
    assert.equal(readFileSync(authorFile, 'utf8'), before);
  }
  const reopened = openReviewStateDb(rootDir);
  try {
    const rows = reopened.prepare('SELECT * FROM finding_backlog').all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].head_sha, head);
    assert.equal(rows[0].outcome, null);
    assert.match(rows[0].reason, /cannot be simplified safely in this commit/);
  } finally { reopened.close(); }
  assert.equal(db.prepare('SELECT count(*) n FROM finding_batches').get().n, 0);
});

test('an advisory-only author-line plan records a pending deferral without an edit', async t => {
  const { rootDir, db, planFile, authorFile } = fixture(t);
  const before = readFileSync(authorFile, 'utf8');
  writeFileSync(planFile, JSON.stringify(plan));
  const result = await main([repo, '7', '1', planFile], {
    rootDir, env: { HAM_REVIEWED_SHA: head }, readReviewImpl: async () => review,
    loadPolicy: () => ({ strictNonBlockingRemediation: false }),
  });
  assert.equal(result.action, 'defer');
  assert.equal(result.backlogRecorded, true);
  assert.deepEqual(db.prepare('SELECT head_sha, reason, outcome FROM finding_backlog').get(),
    { head_sha: head, reason: result.reason, outcome: null });
  assert.equal(readFileSync(authorFile, 'utf8'), before);
});

test('the default Hammer review read preserves literal escapes when recording a deferral', async t => {
  const { rootDir, db, planFile } = fixture(t);
  const exactBody = body.replace('routing table can', String.raw`routing table containing \u0000 can`);
  db.prepare('UPDATE reviewer_passes SET body_md=?').run(exactBody);
  const entitledToken = 'fixture-hammer-token';
  const options = {
    rootDir,
    env: { HAM_REVIEWED_SHA: head, HAMMER_LACEY_GH_TOKEN: entitledToken, GH_TOKEN: 'ambient-fixture' },
    loadPolicy: () => ({ strictNonBlockingRemediation: false }),
  };
  const args = [repo, '7', '1', planFile];
  await assert.rejects(main(args, {
    ...options,
    readReviewImpl: async () => ({ ...review, body: exactBody.replaceAll(String.raw`\u0000`, String.raw`\^@`) }),
  }), /findings-capture-not-current: version-mismatch/);
  assert.equal(db.prepare('SELECT count(*) n FROM finding_backlog').get().n, 0);

  let reads = 0;
  const result = await main(args, {
    ...options,
    env: { ...options.env, HQ_WORKER_NETWORK_PROFILE: 'full', HTTPS_PROXY: proxy },
    execFileImpl: () => assert.fail('a successful direct read must not use gh'),
    fetchImpl: async (url, request) => {
      reads += 1;
      assert.equal(url, `https://api.github.com/repos/${repo}/pulls/7/reviews/1`);
      assert.equal(request.method, 'GET');
      assert.equal(new Headers(request.headers).get('authorization'), `token ${entitledToken}`);
      return Response.json({ ...review, body: exactBody });
    },
  });
  assert.equal(reads, 1);
  assert.equal(result.backlogRecorded, true);
  assert.equal(db.prepare('SELECT count(*) n FROM finding_backlog').get().n, 1);
});

test('a restricted Hammer edit pre-check reads the exact review through metered gh', async t => {
  const { rootDir, planFile } = fixture(t);
  let directCalls = 0;
  let cliCalls = 0;
  const result = await main([repo, '7', '1', planFile], {
    rootDir, env: { HAM_REVIEWED_SHA: head, HQ_WORKER_NETWORK_PROFILE: 'restricted',
      HTTPS_PROXY: proxy, HAMMER_LACEY_GH_TOKEN: 'entitled-fixture' },
    loadPolicy: () => ({ strictNonBlockingRemediation: false }),
    fetchImpl: () => {
      directCalls += 1;
      refuseDirectConnect();
    },
    execFileImpl: async (command, args, options) => {
      cliCalls += 1;
      assert.equal(command, 'gh');
      assert.deepEqual(args, ['api', `repos/${repo}/pulls/7/reviews/1`]);
      assert.equal(options.env.HTTPS_PROXY, proxy);
      assert.equal(options.env.GH_TOKEN, 'entitled-fixture');
      return { stdout: JSON.stringify(review), stderr: '' };
    },
  });
  assert.equal(directCalls, 1);
  assert.equal(cliCalls, 1);
  assert.equal(result.backlogRecorded, true);
});

test('a dual-stack refusal uses lowercase proxy settings and recovers from TLS and token failures', async () => {
  const tokens = [];
  const result = await fetchHammerReview(repo, 7, 1, {
    env: {
      HQ_WORKER_NETWORK_PROFILE: 'restricted',
      https_proxy: proxy,
      SSL_CERT_FILE: '/fixture/ca.pem',
      UNRELATED_LAUNCH_VALUE: 'fixture-only',
      HAMMER_LACEY_GH_TOKEN: 'rejected-fixture',
      HAMMER_LACEY_GH_TOKEN_EXPIRES_AT: '2099-01-01T00:00:00Z',
      HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND: "printf 'refreshed-fixture\\n'",
    },
    fetchImpl: () => {
      const errors = ['EACCES', 'ECONNREFUSED'].map(code => Object.assign(new Error(`connect ${code}`), {
        code, syscall: 'connect',
      }));
      throw new TypeError('fetch failed', { cause: new AggregateError(errors) });
    },
    execFileImpl: async (_command, _args, options) => {
      assert.equal(options.env.https_proxy, proxy);
      assert.equal(options.env.SSL_CERT_FILE, '/fixture/ca.pem');
      assert.equal(options.env.GITHUB_TOKEN, options.env.GH_TOKEN);
      for (const key of ['UNRELATED_LAUNCH_VALUE', 'HAMMER_LACEY_GH_TOKEN',
        'HAMMER_LACEY_GH_TOKEN_EXPIRES_AT', 'HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND']) {
        assert.equal(Object.hasOwn(options.env, key), false, `${key} leaked to gh`);
      }
      tokens.push(options.env.GH_TOKEN);
      if (tokens.length <= 2) {
        const stderr = tokens.length === 1 ? 'net/http: TLS handshake timeout' : 'gh: Bad credentials (HTTP 401)';
        throw Object.assign(new Error('gh failed'), { code: 1, stderr });
      }
      return { stdout: JSON.stringify(review), stderr: '' };
    },
  });
  assert.deepEqual(tokens, ['rejected-fixture', 'rejected-fixture', 'refreshed-fixture']);
  assert.deepEqual(result, review);
});

test('HTTP 403 and 404 propagate through the edit pre-check without proxy fallback', async t => {
  const { rootDir, planFile } = fixture(t);
  for (const status of [403, 404]) {
    await assert.rejects(main([repo, '7', '1', planFile], {
      rootDir,
      env: { HAM_REVIEWED_SHA: head, GH_TOKEN: 'fixture-token',
        HQ_WORKER_NETWORK_PROFILE: 'restricted', HTTPS_PROXY: proxy },
      loadPolicy: () => assert.fail('the pre-check must stop before evaluating the plan'),
      fetchImpl: async () => Response.json({ message: 'Review unavailable' }, { status }),
      execFileImpl: async () => assert.fail('the proxy route must not be used'),
    }), { status });
  }
});

test('connect refusals on either review route stop with a registered infrastructure reason', async t => {
  const { rootDir, planFile } = fixture(t);
  for (const routeEnv of [
    {},
    { HQ_WORKER_NETWORK_PROFILE: 'full', HTTPS_PROXY: proxy },
    { HQ_WORKER_NETWORK_PROFILE: 'restricted', HTTPS_PROXY: proxy },
  ]) {
    const result = await main([repo, '7', '1', planFile], {
      rootDir, env: { HAM_REVIEWED_SHA: head, GH_TOKEN: 'fixture-token', ...routeEnv },
      loadPolicy: () => assert.fail('the pre-check must stop before evaluating the plan'),
      fetchImpl: refuseDirectConnect,
      execFileImpl: async () => {
        assert.equal(routeEnv.HQ_WORKER_NETWORK_PROFILE, 'restricted');
        throw Object.assign(new Error('gh failed'), { code: 1,
          stderr: 'Get "https://api.github.com/example": proxyconnect tcp: dial tcp 127.0.0.1:12345: connect: connection refused',
        });
      },
    });
    assert.deepEqual(result, { action: 'stop', reason: 'closure-gate-read-unavailable' });
    assert.equal(HAMMER_INFRASTRUCTURE_OUTCOMES.has(result.reason), true);
    assert.equal(editPlanExitCode(result), 1);
  }
});

test('a managed Hammer review read retries a 401 with the launch refresh credential', async () => {
  const authorization = [];
  const result = await fetchHammerReview(repo, 7, 1, {
    env: {
      HAMMER_LACEY_GH_TOKEN: 'rejected-fixture',
      HAMMER_LACEY_GH_TOKEN_EXPIRES_AT: '2099-01-01T00:00:00Z',
      HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND: "printf 'refreshed-fixture\\n'",
    },
    fetchImpl: async (_url, request) => {
      authorization.push(new Headers(request.headers).get('authorization'));
      return authorization.length === 1
        ? Response.json({ message: 'Bad credentials' }, { status: 401 }) : Response.json(review);
    },
  });
  assert.deepEqual(authorization, ['token rejected-fixture', 'token refreshed-fixture']);
  assert.deepEqual(result, review);
});

test('an unmanaged Hammer review read prefers GH_TOKEN and falls back to GITHUB_TOKEN', async () => {
  for (const ghToken of ['explicit-fixture', undefined]) {
    const env = { GITHUB_TOKEN: 'fallback-fixture', ...(ghToken && { GH_TOKEN: ghToken }) };
    const result = await fetchHammerReview(repo, 7, 1, {
      env,
      fetchImpl: async (_url, request) => {
        assert.equal(new Headers(request.headers).get('authorization'), `token ${ghToken || env.GITHUB_TOKEN}`);
        return Response.json(review);
      },
    });
    assert.deepEqual(result, review);
  }
});

test('a Hammer review read rejects malformed response payloads', async () => {
  for (const response of [new Response('<html>proxy error</html>'), Response.json(null), Response.json([])]) {
    await assert.rejects(fetchHammerReview(repo, 7, 1, {
      env: { GH_TOKEN: 'fixture-token' },
      fetchImpl: async () => response,
    }), /Invalid GitHub response: expected a review object/);
  }
});

test('open-PR deferrals become overdue only after the source merges', t => {
  const { rootDir, db } = fixture(t);
  captureReadyFindings({ rootDir, repo, prNumber: 7, headSha: head, count: 1,
    version: createHash('sha256').update(body).digest('hex'),
    deferredFinding: { findingNumber: 1, reason: 'Deferred.' } });
  const now = Date.now() + 72 * 3600_000;
  const open = summarizeFindingBacklog(db, now);
  assert.equal(open.openCount, 1);
  assert.equal(open.areas[0].waitingForMerge, 1);
  assert.equal(findingBacklogAlert(open), null);
  // Merge writers record merged_at; an unknown merge time is outside the automatic window.
  db.prepare("UPDATE reviewed_prs SET pr_state='merged', merged_at=? WHERE repo=? AND pr_number=7")
    .run(new Date(now - 3600_000).toISOString(), repo);
  assert.equal(findingBacklogAlert(summarizeFindingBacklog(db, now)).code, 'review:findings_backlog_overdue');
});

test('in-place CI and blocking repairs do not require reversal coverage', () => {
  const target = { ...plan, kind: undefined, findingNumber: undefined };
  const emptyReview = { ...review, body: '## Blocking issues\n- None.\n## Non-blocking issues\n- None.\n## Verdict\nComment only' };
  assert.equal(checkHammerEditPlan(emptyReview,
    { ...target, editKind: 'in-place', requiredCiRepair: true }).action, 'allow');
  const blocking = { ...review, body: '## Blocking issues\n- The route drops a valid request.\n## Verdict\nRequest changes' };
  assert.equal(checkHammerEditPlan(blocking, { ...plan, reviewedHead: blocking.commit_id,
    editKind: 'in-place', kind: 'blocking', startLine: 45, endLine: 45 }).action, 'allow');
  assert.equal(checkHammerEditPlan(review, { ...plan, editKind: 'in-place' }).action, 'correct');
});

test('an advisory additive test may accompany a required CI code repair', async t => {
  const { rootDir, db, planFile } = fixture(t);
  writeFileSync(planFile, JSON.stringify({ ...plan, editKind: 'additive', codeRepair: 'required-ci', path: 'test/router.test.mjs' }));
  const result = await main([repo, '7', '1', planFile], {
    rootDir, env: { HAM_REVIEWED_SHA: head }, readReviewImpl: async () => review,
    loadPolicy: () => ({ strictNonBlockingRemediation: false }),
  });
  assert.equal(result.action, 'allow');
  assert.equal(db.prepare('SELECT count(*) n FROM finding_backlog').get().n, 0);
});


test('author-line repair plans require trusted current review evidence and valid coordinates', () => {
  for (const [candidate, edit] of [
    [{ ...review, commit_id: 'b'.repeat(40) }, plan],
    [{ ...review, user: { login: 'synthetic-author' } }, plan],
    [{ ...review, body: 'Missing verdict' }, plan],
  ]) {
    assert.equal(checkHammerEditPlan(candidate, edit, { strictNonBlockingRemediation: true }).action, 'stop');
  }
  for (const edit of [{ ...plan, kind: 'unknown' }, { ...plan, findingNumber: 2 },
    { ...plan, endLine: 1 }, { ...plan, path: '' }]) {
    assert.equal(checkHammerEditPlan(review, edit, { strictNonBlockingRemediation: true }).action, 'correct');
  }
});

test('failed or stale backlog capture cannot return a successful deferral receipt', async t => {
  const { rootDir, db, planFile } = fixture(t);
  db.prepare("UPDATE reviewer_passes SET head_sha=?").run('b'.repeat(40));
  await assert.rejects(main([repo, '7', '1', planFile], {
    rootDir, env: { HAM_REVIEWED_SHA: head }, readReviewImpl: async () => review,
    loadPolicy: () => ({ strictNonBlockingRemediation: false }),
  }), /findings-capture-not-current/);
  assert.equal(db.prepare('SELECT count(*) n FROM finding_backlog').get().n, 0);
});

test('owner mismatch refuses deferral before any database write', async t => {
  const { rootDir, db, planFile } = fixture(t);
  let captured = false;
  await assert.rejects(main([repo, '7', '1', planFile], {
    rootDir, env: { HAM_REVIEWED_SHA: head }, readReviewImpl: async () => review,
    loadPolicy: () => ({ strictNonBlockingRemediation: false }),
    assertOwner: (root) => assertFindingDisputeOwner(root, {
      geteuidImpl: () => process.geteuid() + 1,
    }),
    captureImpl: () => { captured = true; },
  }), error => error.exitCode === 78 && /refusing cross-user write/.test(error.message));
  assert.equal(captured, false);
  assert.equal(db.prepare('SELECT count(*) n FROM finding_backlog').get().n, 0);
});

test('unknown canonical findings refuse deferral before capture', async t => {
  const { rootDir, planFile } = fixture(t);
  let captured = false;
  const malformed = { ...review, body: body.replace('**Keep routing simple**', '**<title>**')
    .replace('`src/router.mjs`', '`<path>`') };
  await assert.rejects(main([repo, '7', '1', planFile], {
    rootDir, env: { HAM_REVIEWED_SHA: head }, readReviewImpl: async () => malformed,
    loadPolicy: () => ({ strictNonBlockingRemediation: false }),
    captureImpl: () => { captured = true; },
  }), /non-blocking-findings-unknown/);
  assert.equal(captured, false);
});

test('duplicate captured passes reuse the existing pending content identity', async t => {
  const { rootDir, db, planFile } = fixture(t);
  const dependencies = { rootDir, env: { HAM_REVIEWED_SHA: head }, readReviewImpl: async () => review,
    loadPolicy: () => ({ strictNonBlockingRemediation: false }) };
  await main([repo, '7', '1', planFile], dependencies);
  const key = { repo, prNumber: 7, attemptNumber: 2, passKind: 'rereview' };
  const pass = beginReviewerPass(rootDir, { ...key, reviewerClass: 'codex', headSha: head });
  updateReviewerPassBodyCapture(rootDir, { ...key, bodyMd: body, verdict: 'comment-only' });
  db.prepare("UPDATE reviewer_passes SET gh_comment_id='2',body_captured_at='2026-01-02' WHERE pass_id=?")
    .run(pass.pass_id);
  assert.equal((await main([repo, '7', '2', planFile], dependencies)).action, 'defer');
  assert.equal(db.prepare('SELECT count(*) n FROM finding_backlog').get().n, 1);
});

test('ordinary ready capture stays compatible and invalid deferral rolls back', t => {
  const { rootDir, db } = fixture(t);
  const args = { rootDir, repo, prNumber: 7, headSha: head, count: 1,
    version: createHash('sha256').update(body).digest('hex') };
  for (const deferredFinding of [
    { findingNumber: 2, reason: 'Deferred.' },
    { findingNumber: 1, reason: 'two\nlines' },
  ]) {
    assert.throws(() => captureReadyFindings({ ...args, deferredFinding }), /findings-deferral/);
    assert.equal(db.prepare('SELECT count(*) n FROM finding_backlog').get().n, 0);
  }
  assert.equal(captureReadyFindings(args), 1);
  assert.equal(captureReadyFindings(args), 0);
  assert.equal(db.prepare('SELECT reason FROM finding_backlog').get().reason, null);
});

test('hammer contract invokes the pre-edit helper and distinguishes deferred audit counts', () => {
  const prompt = readFileSync(new URL('../templates/hammer-prompt.md', import.meta.url), 'utf8');
  assert.match(prompt, /Before editing any author-introduced line,[^\n]*bounded helper/);
  assert.match(prompt, /HAM_DISPUTE_OWNER=\$\(stat -f '%Su' <<ROOT_DIR>>\/data\/reviews\.db\)/);
  assert.match(prompt, /HAM_DISPUTE_RUN=\(sudo -A -H -u "\$HAM_DISPUTE_OWNER"/);
  assert.match(prompt, /alarm shift; exec @ARGV' 90 "\$\{HAM_DISPUTE_RUN\[@\]\}" "\$HAM_NODE_BIN" \\\n  <<ROOT_DIR>>\/bin\/hammer-edit-plan\.mjs/);
  assert.match(prompt, /Exit 20 records the non-blocking finding[^\n]*\nand means make no edit/);
  assert.match(prompt, /separate counts\n   for remediated and deferred findings/);
});
