import './helpers/rate-limit-state-isolation.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fetchPostFixReviewDiff, fetchReviewerDiffInput } from '../src/reviewer-repo-checkout.mjs';
import { beginReviewerPass } from '../src/reviewer-pass-tokens.mjs';
import { updateReviewerPassBodyCapture } from '../src/review-body-capture.mjs';
import { mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { loadConfig } from '../src/config-loader.mjs';
import { loadRoleConfig } from '../src/role-config.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readPrTenure, tenureReviewReason, tenureReviewRange, tenureReviewerAllowed,
  tenureHeadNeedsReview, postFixReviewReason, queueTenureReview, readTenureReviewRange,
  formatTenureReviewRange } from '../src/pr-tenure.mjs';
import { readDaemonBuildIdentity } from '../src/daemon-worker-identity.mjs';
import { openReviewStateDb, ensureReviewStateSchema, requestReviewRereview } from '../src/review-state.mjs';
import { dispatchRemediationViaHq } from '../src/follow-up-remediation.mjs';
import { getHeadCloserCommitSuppression } from '../src/head-closer-commit-suppression.mjs';
import { resolveHamTerminalRemediationEvidence, composeCloserPrompt, closerTemplateValues } from '../src/ama/dispatch-closer.mjs';
import { remediationCloseout, closeoutRereview } from '../src/remediation-closeout.mjs';
import { deriveNextActionSnapshot } from '../src/pr-next-action.mjs';
import { buildReviewerExtraContext, buildReviewerPrompt } from '../src/reviewer-prompt.mjs';
import { renderHammerBootstrap, renderHammerProcedure } from '../src/hammer-procedure.mjs';
import { isDaemonMergeReviewAllowed } from '../src/ama/daemon-merge.mjs';

const repo = 'example/widget';
const tenureEnabledEnv = { AGENT_OS_WORKER_POOL_TENURE_ENABLED: 'true' };
test('TENUREGATE-01: disabled shared tenure reader never reads opener, launch or head provenance', async () => {
  const forbidden = async () => assert.fail('disabled tenure cannot read dispatch evidence');
  assert.equal(await readPrTenure({ repo, prNumber: 7, headSha,
    env: { AGENT_OS_WORKER_POOL_TENURE_ENABLED: 'false',
      ADVERSARIAL_DISPATCH_READS_ENABLED: '1', ADVERSARIAL_WORKER_OBSERVATIONS_ENABLED: '1' },
    readBuildIdentityImpl: forbidden, readLaunchesImpl: forbidden, readHeadProvenanceImpl: forbidden }), null);
});
test('TENUREGATE-01: tenure enabled uses the existing module/top/env config cascade and defaults off', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tenure-config-'));
  try {
    const topPath = join(dir, 'top.yaml'), modulePath = join(dir, 'module.yaml');
    writeFileSync(topPath, 'version: 1\n');
    writeFileSync(modulePath, '{}\n');
    const read = (env = {}) => loadRoleConfig({ topPath, modulePaths: [modulePath], env, loaderImpl: loadConfig })
      .get('worker_pool.tenure.enabled');
    assert.equal(read(), false);
    writeFileSync(modulePath, 'worker_pool:\n  tenure:\n    enabled: true\n');
    assert.equal(read(), true);
    writeFileSync(topPath, 'version: 1\nworker_pool:\n  tenure:\n    enabled: false\n');
    assert.equal(read(), false);
    assert.equal(read({ AGENT_OS_WORKER_POOL_TENURE_ENABLED: 'true' }), true);
    assert.throws(() => read({ AGENT_OS_WORKER_POOL_TENURE_ENABLED: 'invalid' }), { name: 'AgentOSConfigError' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
const previousHead = 'a'.repeat(40), headSha = 'b'.repeat(40), otherHead = 'c'.repeat(40);
const at = '2026-01-01T00:00:00.000Z';
const tenure = { tenureId: 'ten_fixture', workerClass: 'codex', launchRequestId: 'lrq_build' };
const quiet = { warn() {}, log() {}, error() {} };
function root(t) {
  const path = mkdtempSync(join(tmpdir(), 'ten-06-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

for (const tenureId of [undefined, null, '', 'ten_fixture']) {
  test(`build launch tenure routing: ${String(tenureId)}`, async () => {
    const result = await readPrTenure({ repo, prNumber: 7, env: tenureEnabledEnv,
      readBuildIdentityImpl: async args => {
        assert.equal(args.headSha, undefined, 'stable opener survives remediation head movement');
        return { ok: true, rows: [{ launch_request_id: 'lrq_build', worker_class: 'codex' }] };
      },
      readLaunchesImpl: async selector => {
        assert.deepEqual(selector, { launch_request_ids: ['lrq_build'] });
        return { ok: true, rows: [{ launch_request_id: 'lrq_other', tenureId: 'ten_other' },
          { launch_request_id: 'lrq_build', tenureId }] };
      } });
    assert.deepEqual(result, tenureId ? tenure : null);
  });
}

test('interactive opener is untenured without a launch row', async () => {
  const calls = [];
  assert.equal(await readPrTenure({ repo, prNumber: '7', env: tenureEnabledEnv,
    readBuildIdentityImpl: async () => ({ ok: true, rows: [
      { launch_request_id: 'interactive.claude-code.7', worker_class: 'claude-code', signal_kind: 'pr_opened' },
    ] }),
    readLaunchesImpl: async selector => {
      calls.push(selector);
      return { ok: true, rows: [] };
    },
  }), null);
  assert.deepEqual(calls, []);
});

for (const launchId of ['lrq_build', 'interactive.claude-code.8', 'interactive.claude.7',
  'interactive.claude-code.07', 'interactive.claude-code.7.extra', 'interactive.claude-code.7\n']) {
  test(`missing launch still refuses tenure for ${JSON.stringify(launchId)}`, async () => {
    await assert.rejects(readPrTenure({ repo, prNumber: 7, env: tenureEnabledEnv,
      readBuildIdentityImpl: async () => ({ ok: true, rows: [{ launch_request_id: launchId }] }),
      readLaunchesImpl: async selector => {
        assert.deepEqual(selector, { launch_request_ids: [launchId] });
        return { ok: true, rows: [] };
      },
    }), { message: 'tenure-build-launch-unavailable' });
  });
}

test('interactive opener matching does not coerce booleans or noncanonical PR strings', async () => {
  for (const [prNumber, canonical] of [[true, 1], ['07', 7], [' 7 ', 7], ['7\n', 7]]) {
    const launchId = `interactive.claude-code.${canonical}`;
    await assert.rejects(readPrTenure({ repo, prNumber, env: tenureEnabledEnv,
      readBuildIdentityImpl: async () => ({ ok: true, rows: [{ launch_request_id: launchId }] }),
      readLaunchesImpl: async selector => {
        assert.deepEqual(selector, { launch_request_ids: [launchId] });
        return { ok: true, rows: [] };
      },
    }), { message: 'tenure-build-launch-unavailable' });
  }
});

test('no confirmed opener still returns null without consulting launches', async () => {
  assert.equal(await readPrTenure({ repo, prNumber: 7, env: tenureEnabledEnv,
    readBuildIdentityImpl: args => readDaemonBuildIdentity(args, {
      readWorkerObservationImpl: async () => ({ ok: true, rows: [] }),
    }),
    readLaunchesImpl: async () => assert.fail('unconfirmed opener cannot trigger a launch lookup'),
  }), null);
});

test('unavailable launch evidence cannot establish untenured behavior', async () => {
  await assert.rejects(readPrTenure({ repo, prNumber: 7, env: tenureEnabledEnv,
    readBuildIdentityImpl: async () => ({ ok: true, rows: [{ launch_request_id: 'lrq_build' }] }),
    readLaunchesImpl: async () => ({ ok: false }) }), /tenure-build-launch-unavailable/);
  assert.equal(await readPrTenure({ repo, prNumber: 7, env: tenureEnabledEnv }), null, 'standalone stays offline');
});

for (const launchId of [undefined, null, '', 'lrq_unindexed']) {
  test(`incomplete stage launch preserves opener review routing (${String(launchId)})`, async () => {
    const calls = [];
    const result = await readPrTenure({ repo, prNumber: 7, headSha, env: tenureEnabledEnv,
      readBuildIdentityImpl: async () => ({ ok: true, rows: [{ launch_request_id: 'lrq_build' }] }),
      readHeadProvenanceImpl: async () => ({ ok: true, rows: [
        { head_sha: headSha, launch_request_id: launchId, worker_class: 'hammer-claude' },
      ] }),
      readLaunchesImpl: async selector => {
        calls.push(selector);
        return { ok: true, rows: selector.launch_request_ids[0] === 'lrq_build'
          ? [{ launch_request_id: 'lrq_build', tenureId: tenure.tenureId, worker_class: 'codex' }] : [] };
      },
    });
    assert.deepEqual(result, tenure);
    assert.equal(calls.length, launchId ? 2 : 1, 'never query an absent launch ID');
    assert.equal(tenureReviewerAllowed(result, 'codex'), false);
    assert.equal(tenureHeadNeedsReview(Boolean(result), previousHead, headSha), true);
  });
}

test('unreadable stage launch and mismatched head evidence still defer routing', async () => {
  const options = { repo, prNumber: 7, headSha, env: tenureEnabledEnv,
    readBuildIdentityImpl: async () => ({ ok: true, rows: [{ launch_request_id: 'lrq_build' }] }),
    readHeadProvenanceImpl: async () => ({ ok: true, rows: [{ head_sha: headSha, launch_request_id: 'lrq_stage' }] }),
    readLaunchesImpl: async selector => selector.launch_request_ids[0] === 'lrq_build'
      ? { ok: true, rows: [{ launch_request_id: 'lrq_build', tenureId: tenure.tenureId }] }
      : { ok: false, reason: 'transport-unavailable' },
  };
  await assert.rejects(readPrTenure(options), /tenure-stage-launch-unavailable/);
  await assert.rejects(readPrTenure({ ...options,
    readHeadProvenanceImpl: async () => ({ ok: true, rows: [{ head_sha: otherHead }] }),
  }), /tenure-head-provenance-mismatch/);
});

for (const sameTenure of [true, false]) test(`exact-head producer family binds to the PR tenure (same=${sameTenure})`, async () => {
  const result = await readPrTenure({ repo, prNumber: 7, headSha, env: tenureEnabledEnv,
    readBuildIdentityImpl: async args => {
      assert.equal(args.headSha, undefined);
      return { ok: true, rows: [{ launch_request_id: 'lrq_build', worker_class: 'codex' }] };
    },
    readHeadProvenanceImpl: async selector => {
      assert.equal(selector.head_sha, headSha);
      assert.equal(selector.builder_identity, true);
      return { ok: true, rows: [{ launch_request_id: 'lrq_stage', head_sha: headSha, worker_class: 'hammer-claude' }] };
    },
    readLaunchesImpl: async selector => ({ ok: true, rows: selector.launch_request_ids.map(id => ({
      launch_request_id: id, tenureId: id === 'lrq_build' || sameTenure ? tenure.tenureId : 'ten_other',
      worker_class: id === 'lrq_build' ? 'codex' : 'hammer-claude',
    })) }),
  });
  assert.equal(tenureReviewerAllowed(result, 'codex'), false);
  assert.equal(tenureReviewerAllowed(result, 'claude'), !sameTenure);
  assert.equal(tenureReviewerAllowed(result, 'gemini'), true);
});

test('tenured native remediator keeps its class and PR alias; untenured argv is unchanged', async t => {
  const path = root(t);
  const calls = [];
  const args = {
    hqRoot: path, workerClass: 'remediator-codex', repo, prNumber: 7,
    branch: 'fixture/remediation', promptPath: join(path, 'prompt.md'), jobId: 'fixture-round',
    env: { HQ_ROOT: path, HQ_PARENT_SESSION: 'fixture-session', HQ_PROJECT: 'fixture',
      AGENT_OS_ROLES_ADVERSARIAL_ORCHESTRATION_MODE: 'agentos' },
    execFileImpl: async (_command, argv) => {
      calls.push(argv);
      return { stdout: JSON.stringify(argv[1] === 'status'
        ? { status: 'queued', workspacePath: path }
        : { launch_request_id: 'lrq_stage', dispatch_id: 'dispatch_stage' }) };
    },
  };
  const worker = await dispatchRemediationViaHq({ ...args, readPrTenureImpl: async () => tenure });
  assert.equal(worker.workerClass, 'remediator-codex');
  assert.equal(worker.originTenureId, tenure.tenureId);
  const boundArgv = calls[0];
  assert.equal(boundArgv[boundArgv.indexOf('--pr') + 1], '7');
  assert.equal(boundArgv[boundArgv.indexOf('--worker-class') + 1], 'remediator-codex');
  calls.length = 0;
  // Native is the reference argv. Only transport selection differs for tenure.
  const nativeArgs = { ...args, env: { ...args.env, AGENT_OS_ROLES_ADVERSARIAL_ORCHESTRATION_MODE: 'native' } };
  const unbound = await dispatchRemediationViaHq({ ...nativeArgs, readPrTenureImpl: async () => null });
  assert.deepEqual(calls[0], boundArgv);
  assert.equal('originTenureId' in unbound, false);
});

test('tenure refuses trailer and HAM certificate suppression', async () => {
  const result = await getHeadCloserCommitSuppression({ repoPath: repo, prNumber: 7, headSha,
    readPrTenureImpl: async () => tenure,
    activeHammerPublicationImpl: () => null,
    fetchVerifiedCommitFromLocalGitImpl: () => { throw new Error('must not certify a tenured head'); },
  });
  assert.deepEqual(result, { suppressed: false, reason: 'tenure-independent-review-required', headSha });
  assert.equal(await resolveHamTerminalRemediationEvidence({
    repoPath: repo, prNumber: 7, reviewState: { headSha: previousHead }, prMetadata: { headSha },
    readPrTenureImpl: async () => tenure,
    fetchHeadCloserVerifiedCommitImpl: () => { throw new Error('must not resolve certificate'); },
  }), null);
});

test('a live tenured publisher retains custody without certifying its head', async () => {
  const result = await getHeadCloserCommitSuppression({ repoPath: repo, prNumber: 7, headSha,
    readPrTenureImpl: async () => tenure,
    activeHammerPublicationImpl: () => ({ suppressed: true, reason: 'active-closer-merge-lease', headSha }),
  });
  assert.deepEqual(result, { suppressed: true, reason: 'closer-publication-unconfirmed', headSha });
});

test('untenured suppression returns the original publication result byte-for-byte', async () => {
  const original = { suppressed: true, reason: 'active-closer-published-head', headSha };
  assert.equal(await getHeadCloserCommitSuppression({ repoPath: repo, prNumber: 7, headSha,
    readPrTenureImpl: async () => null, activeHammerPublicationImpl: () => original }), original);
});

test('transient tenure lookup failure leaves suppression unresolved without probing certificates', async () => {
  const warnings = [];
  const result = await getHeadCloserCommitSuppression({ repoPath: repo, prNumber: 7, headSha,
    readPrTenureImpl: async () => { throw new Error('dispatch-unavailable'); },
    logger: { warn: message => warnings.push(message) },
    activeHammerPublicationImpl: () => null,
    fetchVerifiedCommitFromLocalGitImpl: () => assert.fail('unknown tenure cannot certify a head'),
  });
  assert.deepEqual(result, { suppressed: false, reason: 'tenure-unavailable', headSha });
  assert.match(warnings[0], /dispatch-unavailable/);
});

test('transient tenure lookup failure preserves active writer custody without certifying its head', async () => {
  const errors = [];
  const result = await getHeadCloserCommitSuppression({ repoPath: repo, prNumber: 7, headSha,
    readPrTenureImpl: async () => { throw new Error('dispatch-unavailable'); },
    logger: { warn: () => assert.fail('caller owns tenure warning deduplication') },
    onTenureReadError: error => errors.push(error.message),
    activeHammerPublicationImpl: () => ({ suppressed: true, reason: 'active-closer-merge-lease', headSha }),
    fetchVerifiedCommitFromLocalGitImpl: () => assert.fail('unknown tenure cannot certify a head'),
  });
  assert.deepEqual(result, { suppressed: true, reason: 'closer-publication-unconfirmed', headSha });
  assert.deepEqual(errors, ['dispatch-unavailable']);
});
for (const status of ['pending', 'pending-upstream', 'ci-blocked']) {
  test(`already queued tenure request is read-only while another writer holds reviews.db (${status})`, t => {
    const rootDir = root(t), db = openReviewStateDb(rootDir);
    t.after(() => db.close());
    ensureReviewStateSchema(db);
    db.pragma('busy_timeout = 1');
    db.prepare(`INSERT INTO reviewed_prs
      (repo, pr_number, reviewed_at, reviewer, review_status, revision_ref, rereview_reason, review_attempts)
      VALUES (?, 7, ?, 'gemini', ?, ?, ?, 4)`)
      .run(repo, at, status, headSha, tenureReviewReason(previousHead, headSha));
    const before = db.prepare('SELECT * FROM reviewed_prs').get();
    const writer = openReviewStateDb(rootDir);
    try {
      writer.exec('BEGIN IMMEDIATE');
      const result = queueTenureReview({ db, repo, prNumber: 7, previousHead, headSha,
        request: () => assert.fail('already queued request must not be reset') });
      assert.equal(result.reason, 'exact-head-already-pending');
      assert.deepEqual(db.prepare('SELECT * FROM reviewed_prs').get(), before);
    } finally {
      if (writer.inTransaction) writer.exec('ROLLBACK');
      writer.close();
    }
  });
}

test('exact-head request persists remediation range, preserves budgets and never resets a live claim', t => {
  const rootDir = root(t), db = openReviewStateDb(rootDir);
  t.after(() => db.close());
  ensureReviewStateSchema(db);
  db.prepare(`INSERT INTO reviewed_prs
    (repo, pr_number, reviewed_at, reviewer, review_status, review_attempts, reviewer_head_sha, revision_ref)
    VALUES (?, 7, ?, 'gemini', 'posted', 4, ?, ?)`).run(repo, at, previousHead, previousHead);
  const request = args => requestReviewRereview({ rootDir, db, logger: quiet, ...args });
  const first = queueTenureReview({ db, request, repo, prNumber: 7, previousHead, headSha });
  assert.equal(first.triggered, true);
  let row = db.prepare('SELECT * FROM reviewed_prs').get();
  assert.equal(row.revision_ref, headSha);
  assert.equal(row.review_status, 'pending');
  assert.equal(row.review_attempts, 4);
  assert.deepEqual(readTenureReviewRange({ rootDir, repo, prNumber: 7, headSha }), { previousHead, headSha });
  assert.equal(readTenureReviewRange({ rootDir, repo, prNumber: 7, headSha: otherHead }), null);
  db.prepare(`UPDATE reviewed_prs SET revision_ref = ?, infra_auto_recover_attempts = 2,
    review_population_retry_attempts = 3`).run(previousHead);
  queueTenureReview({ db, request, repo, prNumber: 7, previousHead, headSha });
  row = db.prepare('SELECT * FROM reviewed_prs').get();
  assert.equal(row.revision_ref, headSha);
  assert.equal(row.review_attempts, 4);
  assert.equal(row.infra_auto_recover_attempts, 2);
  assert.equal(row.review_population_retry_attempts, 3);
  assert.deepEqual(readTenureReviewRange({ rootDir, repo, prNumber: 7, headSha }), { previousHead, headSha });
  db.prepare("UPDATE reviewed_prs SET review_status = 'reviewing', reviewer_head_sha = ?").run(headSha);
  queueTenureReview({ db, request, repo, prNumber: 7, previousHead, headSha });
  row = db.prepare('SELECT * FROM reviewed_prs').get();
  assert.equal(row.review_status, 'reviewing');
  assert.equal(row.review_attempts, 4);
  db.prepare("UPDATE reviewed_prs SET review_status = 'posted'").run();
  const settled = queueTenureReview({ db, request, repo, prNumber: 7, previousHead, headSha });
  assert.equal(settled.reason, 'exact-head-already-reviewed');
  assert.equal(db.prepare('SELECT review_status FROM reviewed_prs').get().review_status, 'posted');
  const explicit = request({ repo, prNumber: 7, targetRevisionRef: headSha, preserveBudgets: true,
    requestedAt: at, reason: postFixReviewReason(previousHead, headSha),
    explicitReviewRequest: { requestId: 'posted-delta', actor: 'fixture-reviewer' } });
  assert.equal(explicit.reason, 'review-already-posted');
  assert.equal(db.prepare('SELECT count(*) AS count FROM explicit_review_intents').get().count, 0);
  db.prepare("UPDATE reviewed_prs SET review_status = 'pending', pr_state = 'merged', rereview_reason = NULL").run();
  queueTenureReview({ db, request, repo, prNumber: 7, previousHead, headSha });
  row = db.prepare('SELECT * FROM reviewed_prs').get();
  assert.equal(row.pr_state, 'merged');
  assert.equal(row.rereview_reason, null, 'terminal state cannot receive a new review intent');
});

test('reviews-next-round family predicate excludes the author and its aliases', () => {
  for (const workerClass of ['codex', 'clio-agent', 'remediator-codex']) {
    assert.equal(tenureReviewerAllowed({ ...tenure, workerClass }, 'codex'), false);
    assert.equal(tenureReviewerAllowed({ ...tenure, workerClass }, 'claude'), true);
    assert.equal(tenureReviewerAllowed({ ...tenure, workerClass }, 'gemini'), true);
  }
  assert.equal(tenureReviewerAllowed({ workerClass: 'unknown' }, 'gemini'), false);
});

test('final remediation queues independent review through the existing full-review owner', t => {
  const rootDir = root(t);
  const job = { repo, prNumber: 7, revisionRef: previousHead, status: 'in_progress',
    finalRound: 'comment-only', reviewBody: '## Blocking issues\n- None.\n## Verdict\nComment only',
    remediationWorker: { originTenureId: tenure.tenureId },
    remediationPlan: { currentRound: 2, maxRounds: 2 } };
  const snapshot = deriveNextActionSnapshot({ subjectKey: repo, head: headSha, observedAt: at,
    observations: { policy: { autonomousMergeExecutionEnabled: true, strictMode: true },
      leases: { closer: null }, launches: { closer: null } } });
  const decide = candidate => remediationCloseout({ rootDir, job: candidate, snapshot, completedAt: at,
    headSha, workerPushedHeadSha: headSha, ciGate: { state: 'green', headSha } });
  const bound = decide(job), reReview = closeoutRereview(bound);
  assert.equal(bound.decision.action, 'review');
  assert.equal(bound.decision.head, headSha);
  assert.equal(reReview.requested, true);
  assert.equal(reReview.reason, postFixReviewReason(previousHead, headSha));
  assert.equal(reReview.suppressed, undefined);
  const unbound = decide({ ...job, remediationWorker: {} });
  assert.equal(unbound.decision.action, 'hammer');
  assert.equal(closeoutRereview(unbound).requested, false);
});

for (const slim of [false, true]) test(`review prompt contains exact remediation range (slim=${slim})`, async () => {
  const context = await buildReviewerExtraContext({ repo, prNumber: 7, prContext: { headRefOid: headSha },
    reviewModeDecision: { slim, lowRiskClasses: [], stats: { files: 1, added: 1, removed: 0 } }, log: quiet,
    readTenureReviewRangeImpl: () => ({ previousHead, headSha }),
    readFindingDisputeReservationsImpl: () => [], fetchLinkedSpecContentsImpl: async () => '',
    buildHardeningReviewContextImpl: async () => '',
  });
  const prompt = buildReviewerPrompt({ promptPrefix: 'Review.', extraContext: context, diff: 'fixture' });
  assert.ok(prompt.includes(`Remediation range: ${previousHead}..${headSha}`));
  assert.ok(prompt.includes(`exact head ${headSha}`));
});

test('closer class remains separate; rendered controller inputs and in-lease refusal carry tenure', () => {
  const templateBody = readFileSync(new URL('../templates/hammer-prompt.md', import.meta.url), 'utf8');
  const inputs = { templateBody, repo, prNumber: 7, reviewedSha: previousHead, targetRemediationSha: previousHead,
    hqRoot: '/fixture', rootDir: '/fixture/reviewer', scratchDir: '/fixture/run', amaTrailers: '' };
  assert.equal(composeCloserPrompt(inputs), composeCloserPrompt({ ...inputs, tenureId: null }));
  const prompt = composeCloserPrompt({ ...inputs, tenureId: tenure.tenureId });
  assert.match(prompt, /Keep your merge-authority class and principal/);
  const bootstrap = renderHammerBootstrap(closerTemplateValues({ ...inputs, tenureId: tenure.tenureId }));
  assert.match(bootstrap, /^export HAM_TENURE_REVIEW_REQUIRED=1$/m);
  assert.doesNotMatch(renderHammerBootstrap(closerTemplateValues(inputs)), /HAM_TENURE_REVIEW_REQUIRED/);
  const source = readFileSync(new URL('../bin/hammer-merge.sh', import.meta.url), 'utf8');
  const values = Object.fromEntries([...source.matchAll(/<<([A-Z_]+)>>/g)].map(([, key]) => [key, 'fixture']));
  const rendered = renderHammerProcedure('hammer-merge', { ...values, TENURE_REVIEW_ARG: '--tenure-review ' });
  assert.match(rendered, /--tenure-review --reviewed-sha/);
  assert.match(rendered, /eligibility\.reasons\.push\('tenure-independent-review-required'\)/);
  assert.equal(tenureHeadNeedsReview(true, previousHead, headSha), true);
  assert.equal(tenureHeadNeedsReview(true, headSha, headSha), false);
  assert.equal(tenureHeadNeedsReview(false, previousHead, headSha), false);
  assert.equal(tenureReviewRange(tenureReviewReason(previousHead, headSha), otherHead), null);
});

test('the domain policy controls non-blocking findings', () => {
  const review = { blockingFindingState: 'known', blockingFindingCount: 0,
    nonBlockingFindingState: 'known', nonBlockingFindingCount: 1 };
  assert.equal(isDaemonMergeReviewAllowed(review, { strictNonBlockingRemediation: true }), false);
  assert.equal(isDaemonMergeReviewAllowed(review, { strictMode: true }), true);
  assert.equal(isDaemonMergeReviewAllowed(review, { strictMode: false }), true);
  assert.equal(isDaemonMergeReviewAllowed({ ...review, blockingFindingCount: 1 }, { strictMode: false }), false);
  assert.equal(isDaemonMergeReviewAllowed({ ...review, nonBlockingFindingState: 'unknown' }, { strictMode: false }), false);
});


test('ordinary remediation publishes one delta review on the new head', t => {
  const rootDir = root(t);
  const job = { repo, prNumber: 7, revisionRef: previousHead, status: 'in_progress',
    reviewBody: '## Blocking issues\n- None.\n## Non-blocking issues\n- None.\n## Verdict\nComment only',
    remediationPlan: { currentRound: 2, maxRounds: 2 } };
  const snapshot = deriveNextActionSnapshot({ subjectKey: repo, head: headSha, observedAt: at,
    observations: { policy: { autonomousMergeExecutionEnabled: true }, leases: { closer: null }, launches: { closer: null } } });
  const closeout = remediationCloseout({ rootDir, job, snapshot, completedAt: at,
    headSha, workerPushedHeadSha: headSha, ciGate: { state: 'green', headSha } });
  assert.equal(closeout.decision.action, 'review');
  const review = closeoutRereview(closeout);
  assert.equal(review.requested, true);
  assert.equal(review.reason, postFixReviewReason(previousHead, headSha));
  assert.deepEqual(tenureReviewRange(review.reason, headSha), { previousHead, headSha, delta: true });
  assert.equal(tenureReviewRange(review.reason, otherHead), null);
});

test('a delta reviewer rechecks prior advisories at the published head', t => {
  const rootDir = root(t);
  const previousHead = 'a'.repeat(40), headSha = 'b'.repeat(40);
  const db = openReviewStateDb(rootDir);
  const key = { repo, prNumber: 7, attemptNumber: 1, passKind: 'first-pass' };
  try {
    ensureReviewStateSchema(db);
    db.prepare(`INSERT INTO reviewed_prs (repo, pr_number, reviewed_at, reviewer, review_status, revision_ref, rereview_reason)
      VALUES (?, 7, ?, 'claude', 'pending', ?, ?)`).run(repo, at, headSha, postFixReviewReason(previousHead, headSha));
    const pass = beginReviewerPass(rootDir, { ...key, headSha: previousHead, reviewerClass: 'claude' });
    updateReviewerPassBodyCapture(rootDir, { ...key, verdict: 'comment-only', bodyMd:
      '## Blocking issues\n- None.\n## Non-blocking issues\n- **Missing explanation**\n  - **File:** `src/result.mjs`\n  - **Lines:** 2\n  - **Problem:** The return value needs a description.\n## Verdict\nComment only' });
    db.prepare('UPDATE reviewer_passes SET gh_comment_id=? WHERE pass_id=?').run('7', pass.pass_id);
  } finally {
    db.close();
  }
  const range = readTenureReviewRange({ rootDir, repo, prNumber: 7, headSha });
  assert.equal(range.priorAdvisories[0].file, '`src/result.mjs`');
  assert.match(formatTenureReviewRange(range), /check the cited file and code at the current head/);
  assert.match(formatTenureReviewRange(range), /only if it still applies/);
  const updated = openReviewStateDb(rootDir);
  try {
    updated.prepare('UPDATE reviewed_prs SET domain_id = ? WHERE repo = ? AND pr_number = 7').run('code-pr-security', repo);
  } finally { updated.close(); }
  assert.equal(readTenureReviewRange({ rootDir, repo, prNumber: 7, headSha }), null,
    'an old delta request must still use full review for a security PR');
});

test('post-fix review rejects a moved merge base and accepts an unchanged base', async t => {
  const checkoutDir = root(t);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'core.hooksPath=/dev/null', ...args], { cwd: checkoutDir, env, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('commit', '--allow-empty', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  writeFileSync(join(checkoutDir, 'feature.txt'), 'already-reviewed\nneeds-fix\n');
  git('add', 'feature.txt');
  git('commit', '-qm', 'reviewed implementation');
  const reviewed = git('rev-parse', 'HEAD');
  git('checkout', '-q', '--detach', base);
  writeFileSync(join(checkoutDir, 'upstream.txt'), 'unrelated base change\n');
  git('add', 'upstream.txt');
  git('commit', '-qm', 'upstream moved');
  const newBase = git('rev-parse', 'HEAD');
  writeFileSync(join(checkoutDir, 'feature.txt'), 'already-reviewed\nrepaired\n');
  git('add', 'feature.txt');
  git('commit', '-qm', 'replayed implementation and fix');
  const published = git('rev-parse', 'HEAD');
  const range = { checkoutDir, previousHead: reviewed, headSha: published };
  await assert.rejects(fetchPostFixReviewDiff({ ...range, baseSha: newBase }), /base changed between heads/);
  const db = openReviewStateDb(checkoutDir);
  try {
    ensureReviewStateSchema(db);
    db.prepare(`INSERT INTO reviewed_prs
      (repo, pr_number, reviewed_at, reviewer, review_status, revision_ref, rereview_reason)
      VALUES (?, 7, ?, 'claude', 'pending', ?, ?)`).run(repo, at, published, postFixReviewReason(reviewed, published));
  } finally {
    db.close();
  }
  const fallback = await fetchReviewerDiffInput({
    rootDir: checkoutDir, repo, prNumber: 7, headSha: published, checkoutDir, baseSha: newBase,
    fetchPRDiffImpl: async (...args) => {
      assert.deepEqual(args, [repo, 7, published]);
      return Buffer.from(git('diff', newBase, published, '--'));
    },
  });
  assert.equal(fallback.range, null);
  assert.match(fallback.diff, /^\+repaired$/m);
  assert.doesNotMatch(fallback.diff, /upstream\.txt|unrelated base change/);
  const delta = await fetchPostFixReviewDiff({ ...range, baseSha: base });
  assert.match(delta, /^-needs-fix$/m);
  assert.match(delta, /^\+repaired$/m);
  assert.doesNotMatch(delta, /^\+already-reviewed$/m);
});


test('an unreadable tenure store uses the full PR diff', async t => {
  const rootDir = root(t);
  mkdirSync(join(rootDir, 'data'));
  writeFileSync(join(rootDir, 'data', 'reviews.db'), 'invalid fixture database');
  const review = await fetchReviewerDiffInput({ rootDir, repo, prNumber: 7, headSha,
    fetchPRDiffImpl: async (...args) => {
      assert.deepEqual(args, [repo, 7, headSha]);
      return Buffer.from('full PR diff');
    },
  });
  assert.equal(review.range, null);
  assert.equal(review.diff, 'full PR diff');
});
