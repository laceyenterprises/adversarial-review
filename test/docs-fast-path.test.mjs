import test from 'node:test';
import assert from 'node:assert/strict';
import { isDocsOnlyFiles, readDocsFastPath } from '../src/docs-only.mjs';

test('DOCSFASTPATH-01 classify every old and new path, cache revisions, reclassify moved heads', async () => {
  assert.equal(fastMergeFileMatchesCategory({ filename: 'AGENTS.md' }, 'docs'), false);
  assert.equal(isDocsOnlyFiles([{ filename: 'docs/guide.md' }, { filename: 'docs/images/flow.svg' }]), true);
  for (const filename of ['README.md', 'AGENTS.md', 'CLAUDE.md', 'SKILL.md', 'prompts/review.md',
    'personas/reader.md', 'identities/reader.md', 'projects/example/prompts/review.md',
    'src/main.mjs', 'config.yaml', 'docs/config.yaml', 'docs/../src/code.md', 'docs/AGENTS.md',
    'docs/prompts/review.md', 'docs/Prompts/review.md', 'docs/PROMPTS/review.md',
    'docs/nested/Personas/writer.md', 'docs/nested/IDENTITIES/reader.md']) {
    assert.equal(isDocsOnlyFiles([{ filename: 'docs/guide.md' }, { filename }]), false, filename);
    assert.equal(isDocsOnlyFiles([{ filename: 'docs/guide.md', previous_filename: filename }]), false, filename);
  }
  for (const files of [null, [], [{}], [{ filename: 'docs/guide.md', status: 'renamed' }], Array(300).fill({ filename: 'docs/guide.md' })]) {
    assert.equal(isDocsOnlyFiles(files), false);
  }
  let headSha = 'a'.repeat(40), calls = 0;
  const read = () => readDocsFastPath({ repoPath: 'example/manual', prNumber: 1,
    subject: { headSha, baseSha: 'b'.repeat(40), baseRefName: 'main' }, execGhWithRetryImpl: async ({ args }) => {
      calls++;
      return { stdout: JSON.stringify(args[1].includes('/compare/')
        ? { files: [{ filename: headSha.startsWith('a') ? 'docs/guide.md' : 'src/main.mjs' }] }
        : { state: 'open', labels: [], head: { sha: headSha }, base: { sha: 'b'.repeat(40), ref: 'main' } }) };
    } });
  assert.equal((await read()).headSha, headSha);
  await read();
  assert.equal(calls, 1);
  headSha = 'c'.repeat(40);
  assert.equal(await read(), null);
  assert.equal(calls, 2);
});

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readPrTenure } from '../src/pr-tenure.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { maybeRunDocsFastPath } from '../src/docs-fast-path.mjs';
import { projectAdversarialGateStatus, publishAdversarialGateStatus, readGateRecord } from '../src/adversarial-gate-status.mjs';
import { runDaemonCleanMergeAttempt } from '../src/daemon-clean-merge.mjs';
import { emitDocsFastPathAttestation } from '../src/reviewed-attestation.mjs';
import { isEligibleForAmaClosure } from '../src/ama/eligibility.mjs';
import { readAmaAuditEntry } from '../src/ama/audit.mjs';
import { acquireMergeLease, inspectMergeLease } from '../src/ama/merge-lease.mjs';
import { docsReviewRequested } from '../src/docs-only.mjs';
import { fastMergeDecisionFromLabels, fastMergeFileMatchesCategory } from '../src/adapters/subject/github-pr/fast-merge.mjs';

const head = 'd'.repeat(40), base = 'e'.repeat(40);
const evidence = { headSha: head, baseSha: base, baseBranch: 'main' };
const quiet = { log() {}, warn() {} };

test('DOCSFASTPATH-01 merge uses the daemon lease, green exact head and recorded attestation without review or closer', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'docs-fast-path-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  let merged = 0, mergedBeforeAttempt = 0, attested = 0, rollupReads = 0;
  let postMergeRestReads = 0;
  const published = [], comparedRanges = [], daemonResults = [];
  let scenario = 'green';
  let leaseClockOffset = 0, publishedBeforeAttempt = 0;
  const repoPath = 'example/docs-service';
  let prNumber = 2;
  const cfg = { enabled: true, strictMode: true, autonomousMergeExecutionEnabled: true,
    branchProtection: { required: true } };
  const subject = { headSha: head, labels: [], state: 'open' };
  const runDaemonImpl = args => runDaemonCleanMergeAttempt({ ...args,
    env: { HQ_ROOT: rootDir }, logger: quiet,
    time: async (step, run) => step === 'tenure' ? null : run(),
    acquireMergeLeaseImpl: options => {
      assert.equal(published.length, publishedBeforeAttempt + 1);
      assert.equal(published.at(-1), 'success', 'the real daemon publishes the waiver before acquiring the lease');
      return acquireMergeLease({ ...options,
        now: new Date(Date.parse(options.now) + leaseClockOffset).toISOString() });
    },
    fetchRollupImpl: async () => { rollupReads++; return {
      headSha: scenario === 'moved' && rollupReads > 1 ? 'f'.repeat(40) : head,
      title: 'Document the service', body: '', state: merged > mergedBeforeAttempt ? 'MERGED' : 'OPEN', labels: [],
      mergeable: scenario === 'mergeability-unknown' ? 'UNKNOWN'
        : scenario === 'conflict' || (scenario === 'live-conflict' && rollupReads > 1)
        ? 'CONFLICTING' : 'MERGEABLE', mergeStateStatus: 'CLEAN',
      checks: [{ name: 'ci', ...(scenario === 'pending-ci' || (scenario === 'live-pending-ci' && rollupReads > 1)
        ? { status: 'IN_PROGRESS' } : { status: 'COMPLETED', conclusion: scenario === 'red'
          || (scenario === 'live-red' && rollupReads > 1) ? 'FAILURE' : 'SUCCESS' }) },
        { context: 'agent-os/adversarial-gate', state: 'SUCCESS' }],
    }; },
    fetchCiCostImpl: async ({ headSha }) => ({ headSha, ok: true }),
    emitDocsFastPathAttestationImpl: async ({ baseSha }) => {
      assert.equal(inspectMergeLease({ rootDir, repo: repoPath, base: 'main' }).lease.holderHead, head);
      assert.ok(rollupReads > 1, 'live gate was read under the lease before attesting');
      assert.equal(baseSha, scenario === 'base-advanced' ? 'a'.repeat(40) : base);
      assert.equal(readAmaAuditEntry(rootDir, repoPath, prNumber, head).docsFastPath.baseSha, baseSha);
      attested++;
      if (scenario === 'attestation-outage') throw new Error('synthetic record outage');
    },
    readDocsFastPathImpl: readDocsFastPath,
    guardStackedBaseImpl: async () => null,
    execGhWithRetryImpl: async ({ args: command }) => {
      if (command[0] === 'api') {
        const afterMerge = merged > mergedBeforeAttempt;
        if (afterMerge) postMergeRestReads++;
        // Fail any reintroduced post-merge REST read while the rollup remains available.
        if (afterMerge && scenario === 'receipt-rest-outage') {
          throw new Error('gh: Service unavailable (HTTP 503)');
        }
        if (command[1].includes('/compare/')) {
          comparedRanges.push(command[1]);
          return { stdout: JSON.stringify({ files: [{ filename: scenario === 'base-non-docs' ? 'src/code.mjs' : 'docs/guide.md' }] }) };
        }
        assert.equal(command[1], `repos/${repoPath}/pulls/${prNumber}`);
        return { stdout: JSON.stringify({ state: afterMerge ? 'closed' : 'open', merged: afterMerge,
          labels: scenario === 'late-review' ? ['request-review'] : [],
          head: { sha: head }, base: { sha: ['base-advanced', 'base-non-docs'].includes(scenario) ? 'a'.repeat(40) : base,
            ref: scenario === 'retarget' ? 'release' : 'main' } }) };
      }
      assert.deepEqual(command.slice(0, 2), ['pr', 'merge']);
      assert.equal(command[command.indexOf('--match-head-commit') + 1], head);
      assert.ok(attested > 0);
      merged++;
      return { stdout: '', stderr: '' };
    },
  });
  const run = () => maybeRunDocsFastPath({ rootDir, repoPath, prNumber, cfg, subject, logger: quiet,
    readDocsFastPathImpl: async () => evidence,
    publishStatusImpl: async (_root, { decision }) => { published.push(decision.state); },
    fetchProtectionImpl: async () => ({ requiredContexts: ['ci', 'agent-os/adversarial-gate'] }),
    runDaemonImpl: async args => {
      rollupReads = 0;
      postMergeRestReads = 0;
      mergedBeforeAttempt = merged;
      publishedBeforeAttempt = published.length;
      const result = await runDaemonImpl(args);
      daemonResults.push(result);
      return result;
    } });
  for (scenario of ['red', 'conflict', 'live-red', 'live-conflict', 'moved', 'attestation-outage', 'late-review', 'retarget', 'base-non-docs']) {
    prNumber++;
    const priorAttested = attested;
    const handled = await run();
    const normalReview = ['red', 'conflict', 'live-red', 'live-conflict', 'late-review'].includes(scenario);
    if (scenario === 'red') {
      assert.equal(daemonResults.at(-1).reason, 'not-eligible');
      assert.ok(daemonResults.at(-1).reasons.includes('ci-not-green'));
    }
    assert.equal(Boolean(handled), !normalReview, scenario);
    assert.equal(merged, 0, scenario);
    assert.equal(attested - priorAttested, scenario === 'attestation-outage' ? 1 : 0, scenario);
    assert.equal(published.at(-1), normalReview ? 'pending' : 'success', scenario);
    assert.equal(inspectMergeLease({ rootDir, repo: repoPath, base: 'main' }).lease, null, scenario);
  }
  for (const [unsettled, sampledUnderLease] of [
    ['pending-ci', false],
    ['mergeability-unknown', true],
    ['live-pending-ci', true],
  ]) {
    scenario = unsettled;
    prNumber++;
    const priorMerged = merged;
    const priorAttested = attested;
    const priorPublished = published.length;
    assert.equal(await run(), sampledUnderLease ? 'gate-read-failed' : 'not-eligible', unsettled);
    assert.equal(daemonResults.at(-1).permanent, sampledUnderLease ? false : undefined, unsettled);
    assert.equal(rollupReads > 1, sampledUnderLease, unsettled);
    assert.equal(merged, priorMerged);
    assert.equal(attested, priorAttested);
    assert.deepEqual(published.slice(priorPublished), ['success']);
    scenario = 'green';
    leaseClockOffset = sampledUnderLease ? 30_000 : 0;
    assert.equal(await run(), 'terminal', unsettled);
    leaseClockOffset = 0;
    assert.equal(merged, priorMerged + 1, unsettled);
    assert.equal(postMergeRestReads, 0, `REST reads after merging with ${unsettled} recovered`);
  }
  for (scenario of ['green', 'base-advanced', 'receipt-rest-outage']) {
    prNumber++;
    const priorMerged = merged;
    assert.equal(await run(), 'terminal');
    assert.equal(merged, priorMerged + 1);
    assert.equal(daemonResults.at(-1).remoteMergedConfirmed, true, scenario);
    assert.equal(postMergeRestReads, 0, `REST reads after merging in ${scenario}`);
    const audit = readAmaAuditEntry(rootDir, repoPath, prNumber, head);
    assert.equal(audit.closureAuthority, 'docs-fast-path');
    assert.equal(audit.status, 'succeeded');
    assert.equal(audit.reconciliation.needsRepair, false);
    assert.equal(audit.docsFastPath.baseSha, scenario === 'base-advanced' ? 'a'.repeat(40) : base);
    if (scenario === 'base-advanced') {
      assert.ok(comparedRanges.at(-1).includes(`/compare/${'a'.repeat(40)}...${head}`));
      assert.equal(audit.attempts.some(attempt => attempt.permanent === true), false);
    }
  }
  // Exercise the actual Node sign/record boundary; the companion suite runs
  // the production Python interpreter and real Postgres constraint/store.
  let signed, recorded, signCalls = 0;
  const execFileImpl = (_command, command, options) => {
    if (command[1] === 'sign') {
      signCalls++;
      assert.equal(options.env.HCP_SUBJECT, 'ama-daemon');
      assert.equal(command.includes('--verdict'), false);
      assert.ok(command.every(arg => typeof arg === 'string'));
      const value = name => command[command.indexOf(name) + 1];
      signed = { schema_version: 1, repo: repoPath, pr_number: prNumber, head_sha: head,
        parent_head_sha: null, kind: value('--kind'), producer_identity: 'ama-daemon',
        verdict: null, findings_count: null, payload: JSON.parse(value('--payload-json')), ts: value('--ts'),
        signature: { algorithm: 'hcp-hmac-sha256:v1', subject: 'ama-daemon', digest: 'sha256:' + 'x'.repeat(43) } };
      return Promise.resolve({ stdout: JSON.stringify(signed) });
    }
    let resolve;
    const task = new Promise(done => { resolve = done; });
    task.child = { stdin: { end(input) {
      recorded = JSON.parse(input);
      resolve({ stdout: JSON.stringify({ attestation_id: 'example-attestation', repo: repoPath,
        pr_number: prNumber, head_sha: head, kind: 'docs-fast-path' }) });
    } } };
    return task;
  };
  await emitDocsFastPathAttestation({ repo: repoPath, prNumber, headSha: head, execFileImpl, env: {},
    readChainImpl: async () => [] });
  assert.equal(recorded.kind, 'docs-fast-path');
  assert.equal(recorded.head_sha, head);
  assert.deepEqual(recorded.payload, { policy: 'DOCSFASTPATH-01' });
  await emitDocsFastPathAttestation({ repo: repoPath, prNumber, headSha: head, execFileImpl, env: {},
    readChainImpl: async () => [{ ...signed, attestation_id: 'example-attestation', recorded_at: signed.ts }] });
  assert.equal(signCalls, 1, 'restart reuses and re-verifies the already recorded head');
  assert.equal('attestation_id' in recorded, false);
  assert.equal('recorded_at' in recorded, false);
  cfg.autonomousMergeExecutionEnabled = false;
  assert.equal(await run(), 'docs-merge-disabled');
  assert.equal(merged, 6);
});

test('DOCSFASTPATH-01 request-review and operator requests select the full path, including a late request', async () => {
  let calls = 0;
  const args = { subject: { headSha: head, labels: [] }, repoPath: 'example/requests', prNumber: 3,
    cfg: { enabled: true }, readDocsFastPathImpl: async () => evidence,
    publishStatusImpl: async () => {}, fetchProtectionImpl: async () => ({}), logger: quiet,
    runDaemonImpl: async () => { calls++; return { disposition: 'deferred' }; } };
  let configReads = 0;
  assert.equal(await maybeRunDocsFastPath({ ...args, readDocsFastPathImpl: async () => null,
    loadCfg: () => { configReads++; return args.cfg; } }), null);
  assert.equal(configReads, 0, 'ordinary heads add no configuration read');
  assert.equal(await maybeRunDocsFastPath(args), 'deferred');
  for (const overrides of [
    { subject: { ...args.subject, labels: ['request-review'] } },
    { subject: { ...args.subject, labels: ['retrigger-review'] } },
    { subject: { ...args.subject, requested_reviewers: [{ login: 'example-reviewer' }] } },
    { reviewRow: { rereview_reason: 'retrigger-review: operator requested review' } },
  ]) assert.equal(await maybeRunDocsFastPath({ ...args, ...overrides }), null);
  assert.equal(calls, 1);
  assert.equal(docsReviewRequested({ labels: [], requested_teams: [{ slug: 'example-team' }] }), true);
  // The former label-only docs waiver must not route instructions around review.
  assert.equal(fastMergeDecisionFromLabels(['fast-merge:docs']).hasFastMergeLabel, false);
  const eligibility = isEligibleForAmaClosure({}, { labels: ['fast-merge:docs'] },
    { enabled: true, eligibility: { fastMergeLabels: ['fast-merge:docs'] } });
  assert.equal(eligibility.reasons.includes('fast-merge-state-unsupported'), false);
});

test('TENUREDOCSFAST-01 unreadable tenure defers without changing the docs gate status', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'docs-tenure-outage-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const statuses = [];
  const args = { rootDir, subject: { headSha: head, labels: [] }, repoPath: 'example/docs', prNumber: 8,
    cfg: { enabled: true }, logger: quiet, readDocsFastPathImpl: async () => evidence,
    readGateRecordImpl: () => statuses.at(-1),
    readAttemptsImpl: () => [],
    publishStatusImpl: async (_root, { decision }) => { statuses.push(decision); },
    fetchProtectionImpl: async () => ({}),
  };
  const runWithUnavailableTenure = message => maybeRunDocsFastPath({ ...args,
    runDaemonImpl: options => runDaemonCleanMergeAttempt({ ...options,
      time: async (step, run) => {
        if (step !== 'tenure') return run();
        throw new Error(message);
      },
      acquireMergeLeaseImpl: async () => assert.fail('unreadable tenure must stop before lease acquisition'),
    }),
  });
  for (const code of [
    'tenure-dispatch-context-unavailable', 'tenure-build-identity-unavailable',
    'tenure-build-identity-scope-denied', 'tenure-build-launch-missing',
    'tenure-build-launch-unavailable', 'tenure-head-provenance-unavailable',
    'tenure-head-provenance-mismatch', 'tenure-stage-launch-unavailable',
  ]) assert.equal(await runWithUnavailableTenure(code), `tenure-evidence-unavailable:${code}`);
  assert.deepEqual(statuses, []);

  for (const readError of [null, new Error('transport canceled')]) {
    const controller = new AbortController();
    const abortReason = new Error('daemon attempt canceled');
    let attempt;
    const result = await maybeRunDocsFastPath({ ...args,
      runDaemonImpl: options => {
        attempt = runDaemonCleanMergeAttempt({ ...options, signal: controller.signal,
          time: async (step, run) => {
            if (step !== 'tenure') return run();
            controller.abort(abortReason);
            if (readError) throw readError;
            return null;
          },
          acquireMergeLeaseImpl: async () => assert.fail('canceled tenure read must stop before lease acquisition'),
        });
        return attempt;
      },
    });
    assert.equal(result, 'docs-merge-unavailable');
    await assert.rejects(attempt, error => error === abortReason);
  }
  assert.deepEqual(statuses, []);

  await maybeRunDocsFastPath({ ...args, runDaemonImpl: async ({ publishDocsWaiver }) => {
    await publishDocsWaiver();
  } });
  assert.equal(await runWithUnavailableTenure('synthetic tenure outage'), 'tenure-evidence-unavailable:tenure-read-failed');
  assert.deepEqual(statuses.map(({ state, reason }) => ({ state, reason })),
    [{ state: 'success', reason: 'docs-fast-path' }]);
});

test('tenure reads separate cross-repository scope denial, legacy openers and transport failure', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'tenure-opener-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const config = join(rootDir, 'config.yaml');
  writeFileSync(config, 'version: 1\nworker_pool:\n  tenure:\n    enabled: true\n');
  const opener = { launch_request_id: 'fixture-opener', worker_class: 'codex' };
  let identity = { ok: false, reason: 'worker-observation-scope-denied' };
  let launch = { ok: false, reason: 'dispatch-read-unavailable', transient: true };
  const read = () => readPrTenure({ repo: 'example/foreign', prNumber: 764,
    env: { AGENT_OS_CONFIG_PATH: config }, readBuildIdentityImpl: async () => identity,
    readLaunchesImpl: async selector => {
      assert.deepEqual(selector.launch_request_ids, [opener.launch_request_id]);
      return launch;
    } });
  await assert.rejects(read, { message: 'tenure-build-identity-scope-denied' });
  identity = { ok: true, rows: [opener] };
  await assert.rejects(read, { message: 'tenure-build-launch-unavailable' });
  launch = { ok: true, rows: [opener] };
  assert.equal(await read(), null);
  launch.rows = [{ ...opener, tenureId: 'fixture-tenure' }];
  assert.equal((await read()).tenureId, 'fixture-tenure');
});

test('DOCSFASTPATH-01 prior waiver is withdrawn before admission hands an explicit request to review', async () => {
  const statuses = [];
  let daemonCalls = 0;
  const args = { subject: { headSha: head, labels: [] }, repoPath: 'example/withdraw', prNumber: 4,
    cfg: { enabled: true }, logger: quiet, readDocsFastPathImpl: async () => evidence,
    publishStatusImpl: async (_root, status) => { statuses.push(status); },
    fetchProtectionImpl: async () => ({}), runDaemonImpl: async ({ publishDocsWaiver }) => {
      await publishDocsWaiver();
      daemonCalls++;
    } };
  assert.equal(await maybeRunDocsFastPath(args), 'docs-merge-deferred');
  assert.equal(statuses.at(-1).decision.state, 'success');
  for (const override of [
    { subject: { ...args.subject, labels: ['request-review'] } },
    { subject: { ...args.subject, labels: ['retrigger-review'] } },
    { subject: { ...args.subject, requested_reviewers: [{ login: 'reviewer' }] } },
    { subject: { ...args.subject, requested_teams: [{ slug: 'reviewers' }] } },
    { reviewRow: { rereview_reason: 'retrigger-review: operator requested review' } },
    { readDocsFastPathImpl: async () => ({ ...evidence, reviewRequested: true }) },
    { readReviewRow: () => ({ rereview_reason: 'retrigger-review: operator requested review' }) },
  ]) {
    const before = statuses.length;
    assert.equal(await maybeRunDocsFastPath({ ...args, ...override }), null);
    assert.equal(statuses.length, before + 1);
    assert.equal(statuses.at(-1).headSha, head);
    assert.equal(statuses.at(-1).decision.state, 'pending');
    assert.equal(statuses.at(-1).decision.reason, 'docs-review-requested');
    assert.equal(daemonCalls, 1, 'review-request admission cannot merge');
  }
  assert.equal(await maybeRunDocsFastPath({ ...args, subject: { ...args.subject, labels: ['request-review'] },
    publishStatusImpl: async () => { throw new Error('status service unavailable'); } }), 'docs-waiver-withdrawal-unavailable',
  'failed withdrawal owns the wait until the waiver can be withdrawn');
  assert.equal(daemonCalls, 1);
});

test('REVIEWROWLESS-01 settled refusal hands the head to review while routing waits', async () => {
  const receipts = new Map(), states = [];
  let currentEvidence = evidence, daemonCalls = 0, classificationReads = 0;
  const args = { rootDir: '/unused', subject: { headSha: head, labels: [] }, repoPath: 'example/docs', prNumber: 6,
    cfg: { enabled: true }, logger: quiet,
    readDocsFastPathImpl: async () => { classificationReads++; return currentEvidence; },
    readGateRecordImpl: (_root, { headSha }) => receipts.get(headSha),
    publishStatusImpl: async (_root, { headSha, decision }) => {
      states.push(decision.state);
      receipts.set(headSha, decision);
    },
    fetchProtectionImpl: async () => ({}), runDaemonImpl: async ({ publishDocsWaiver }) => {
      await publishDocsWaiver();
      daemonCalls++;
      return { docsReviewRequired: currentEvidence.headSha === head };
    } };
  assert.equal(await maybeRunDocsFastPath(args), null);
  const reviewRow = { reviewer: '', revision_ref: head, failure_message: '[reviewer-capacity] owner=watcher' };
  assert.equal(await maybeRunDocsFastPath({ ...args, reviewRow }), null);
  assert.equal(await maybeRunDocsFastPath({ ...args, reviewRow,
    subject: { ...args.subject, labels: ['request-review'] } }), null);
  assert.equal(receipts.get(head).reason, 'docs-fast-path-not-eligible');
  assert.equal(classificationReads, 1);
  assert.deepEqual(states, ['success', 'pending']);
  assert.equal(daemonCalls, 1);
  currentEvidence = { ...evidence, headSha: 'f'.repeat(40) };
  assert.equal(await maybeRunDocsFastPath({ ...args, reviewRow: { ...reviewRow, revision_ref: currentEvidence.headSha }, subject: {
    ...args.subject, headSha: currentEvidence.headSha,
  } }), 'docs-merge-deferred');
  assert.deepEqual(states, ['success', 'pending', 'success']);
  assert.equal(daemonCalls, 2);
});

test('queued-review projection keeps a withdrawn docs waiver pending across drained polls', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'docs-withdrawal-projection-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { repo: 'example/docs', prNumber: 7, headSha: head };
  const env = { GITHUB_TOKEN: 'fixture', PATH: '/usr/bin:/bin' };
  const statuses = [];
  const execFileImpl = async (_command, args) => {
    statuses.push(args.find(arg => arg.startsWith('state=')));
    return { stdout: '{}', stderr: '' };
  };
  let daemonCalls = 0;
  const args = { rootDir, repoPath: identity.repo, prNumber: identity.prNumber, execFileImpl,
    subject: { headSha: head, labels: [] }, cfg: { enabled: true }, logger: quiet,
    readDocsFastPathImpl: async () => evidence, fetchProtectionImpl: async () => ({}),
    publishStatusImpl: (root, status) => publishAdversarialGateStatus(root, { ...status, env }),
    runDaemonImpl: async ({ publishDocsWaiver }) => {
      await publishDocsWaiver();
      daemonCalls++;
      return { docsReviewRequired: true };
    } };
  assert.equal(await maybeRunDocsFastPath(args), null);
  const reviewRow = { reviewer: '', revision_ref: head, review_status: 'pending',
    failure_message: '[watcher-drain] owner=watcher-operator' };
  for (const reviewer of ['', null, undefined]) {
    const unrouted = { ...reviewRow, reviewer };
    if (reviewer === undefined) delete unrouted.reviewer;
    for (let tick = 0; tick < 2; tick++) {
      assert.equal(await maybeRunDocsFastPath({ ...args, reviewRow: unrouted }), null);
      const projected = await projectAdversarialGateStatus(rootDir, { ...identity, reviewRow: unrouted, execFileImpl, env });
      assert.equal(projected.decision.reason, 'docs-fast-path-not-eligible');
    }
  }
  assert.equal(daemonCalls, 1);
  assert.deepEqual(statuses, ['state=success', 'state=pending']);

  const routed = await projectAdversarialGateStatus(rootDir, {
    ...identity, reviewRow: { ...reviewRow, reviewer: 'claude' }, execFileImpl, env,
  });
  assert.equal(routed.decision.reason, 'review-queued');
  assert.equal(routed.publish.posted, true);
  assert.equal(routed.publish.record.docsFastPathWithdrawn, true);

  // Running status and a later routing reset must not resurrect this head's waiver.
  await projectAdversarialGateStatus(rootDir, { ...identity,
    reviewRow: { ...reviewRow, reviewer: 'claude', review_status: 'reviewing' }, execFileImpl, env });
  for (const reviewer of ['', null, undefined]) {
    const unrouted = { ...reviewRow, reviewer };
    await projectAdversarialGateStatus(rootDir, { ...identity, reviewRow: unrouted, execFileImpl, env });
    assert.equal(readGateRecord(rootDir, identity).docsFastPathWithdrawn, true);
    assert.equal(await maybeRunDocsFastPath({ ...args, reviewRow: unrouted }), null);
  }
  assert.equal(daemonCalls, 1);

  const movedHead = 'f'.repeat(40);
  assert.equal(await maybeRunDocsFastPath({ ...args,
    subject: { ...args.subject, headSha: movedHead },
    reviewRow: { ...reviewRow, revision_ref: movedHead },
    readDocsFastPathImpl: async () => ({ ...evidence, headSha: movedHead }),
  }), null);
  assert.equal(daemonCalls, 2, 'a new head gets an independent fast-path attempt');
});

test('DOCSFASTPATH-01 reader delegates live labels and retains row requests after discovery', async () => {
  let row = {}, liveReads = 0;
  const statuses = [];
  assert.equal(await maybeRunDocsFastPath({ subject: { headSha: head, labels: [] },
    repoPath: 'example/live-requests', prNumber: 5, cfg: { enabled: true }, logger: quiet,
    readReviewRow: () => row,
    readDocsFastPathImpl: async ({ live }) => {
      if (live) { liveReads++; return { ...evidence, reviewRequested: true }; }
      return evidence;
    },
    publishStatusImpl: async (_root, { decision }) => { statuses.push(decision.state); },
    fetchProtectionImpl: async () => ({}),
    runDaemonImpl: async ({ readDocsFastPathImpl, publishDocsWaiver }) => {
      await publishDocsWaiver();
      assert.equal((await readDocsFastPathImpl({ live: true })).reviewRequested, true);
      row = { rereview_reason: 'retrigger-review: operator requested review' };
      assert.equal((await readDocsFastPathImpl({ live: false })).reviewRequested, true);
      return { liveGate: { docsFastPath: { reviewRequested: true } } };
    } }), null);
  assert.equal(liveReads, 1);
  assert.deepEqual(statuses, ['success', 'pending']);
});
