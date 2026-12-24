import './helpers/registry-session-fixture.mjs';
import './helpers/load-aware-timeout-fixture.mjs';
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { maybeDispatchAmaCloser } from './helpers/closer-dispatch-fixture.mjs';
import { readAmaCloserDispatchRecord } from '../src/ama/dispatch-closer.mjs';
import { summarizePRRemediationLedger } from '../src/follow-up-jobs.mjs';
import { githubOwnerTokens } from '../src/github-owner-token.mjs';
import { resetKbRepositoryMemoForTesting } from '../src/kb-repository.mjs';

// KBCLOSE-01: closer/hammer dispatch for knowledge-base repositories.
// Synthetic repository, agent and PR names only.
mock.method(githubOwnerTokens, 'routedOwner', () => null);

const CURRENT_USER = userInfo().username || process.env.USER || process.env.LOGNAME || 'unknown';
const HEAD = 'a'.repeat(40);
const KB_REPO = 'sample/sample-kb';

const REQUIRED_GATE = 'agent-os/adversarial-gate';

function testDeps() {
  const calls = [];
  return {
    calls,
    deliverAlertImpl: async () => {},
    readPullRequestStateImpl: () => null,
    processExecFileImpl: async () => ({ stdout: 'Thu Oct 22 10:18:18 2026\n' }),
    execFileImpl: async (cmd, args, options = {}) => {
      calls.push({ cmd, args, options });
      return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${args[args.indexOf('--pr') + 1]}`, dispatchId: 'lrq_hammer_1', launchRequestId: 'lrq_hammer_1' }), stderr: '' };
    },
    readTemplateImpl: () => 'hammer prompt <<PR_URL>> <<REVIEWED_SHA>> <<TARGET_REMEDIATION_SHA>> <<AMA_TRAILERS>>',
    writeFileImpl: () => {},
    resolveCloserDispatchHarnessImpl: async ({ workerClass }) => ({ workerClass, fellBack: false }),
    readBuildCompletionSignalForPrImpl: () => ({ ok: false, reason: 'missing-build-completion-signal' }),
    readBuildCompletionProducerEvidenceImpl: () => ({ ok: false, reason: 'missing-build-completion-producer-evidence' }),
    logger: { log() {}, info() {}, warn() {}, error() {} },
  };
}

function baseArgs(rootDir, overrides = {}) {
  return {
    reviewState: {
      verdict: 'request changes',
      headSha: HEAD,
      riskClass: 'low',
      remediationPending: false,
      blockingFindingState: 'known',
      blockingFindingCount: 1,
      nonBlockingFindingState: 'known',
      nonBlockingFindingCount: 0,
      operatorApprovedEvidence: null,
      prAuthor: 'builder',
      ...overrides.reviewState,
    },
    prMetadata: {
      prNumber: 404,
      headSha: HEAD,
      isOpen: true,
      isDraft: false,
      mergeableState: 'MERGEABLE',
      labels: [],
      statusCheckRollup: [
        { __typename: 'CheckRun', name: REQUIRED_GATE, conclusion: 'SUCCESS' },
      ],
      branchProtection: { requiredContexts: [REQUIRED_GATE] },
      author: 'builder',
      ...overrides.prMetadata,
    },
    cfg: {
      enabled: true,
      workerClass: 'hammer',
      strictNonBlockingRemediation: true,
      mergeMethod: 'squash',
      eligibility: { riskClasses: ['low'], highRiskRequiresTwoKey: false },
      branchProtection: { required: true },
      ...overrides.cfg,
    },
    options: { env: { ADV_GATE_STATUS_CONTEXT: REQUIRED_GATE } },
    dispatchContext: {
      rootDir,
      repo: KB_REPO,
      prUrl: 'https://github.com/sample/sample-kb/pull/404',
      reviewedSha: HEAD,
      riskClass: 'low',
      requiredGateContext: REQUIRED_GATE,
      reviewedBy: 'codex-reviewer-lacey',
      reviewer: 'codex',
      parentSession: 'session:test:watcher',
      hqPath: '/bin/hq-test',
      hqRoot: join(rootDir, 'hq-root'),
      hqOwnerUser: CURRENT_USER,
      currentUser: CURRENT_USER,
      closerTokenRollupPollDelaysMs: [],
      dispatchedAt: '2026-07-20T12:00:00Z',
      livePrProbeImpl: async () => ({ state: 'OPEN', headBranchExists: true, headRefName: 'codex/live' }),
      ...overrides.dispatchContext,
    },
  };
}

// An exhausted review cycle WITH blocking findings — the hammer is dispatched to
// terminal-remediate them in code as the final rescue lane.
function findingsRemediationArgs(rootDir, overrides = {}) {
  return baseArgs(rootDir, {
    reviewState: {
      reviewCycleExhausted: true,
      ...overrides.reviewState,
    },
    ...overrides,
  });
}

// A CLEAN review (zero findings) that still reaches the closer dispatch surface
// because a required check is still pending. This is a no-terminal-remediation
// mechanical validate-gate-and-click close, so it rides the reserved critical
// lane.
function cleanValidateAndClickArgs(rootDir, overrides = {}) {
  return baseArgs(rootDir, {
    reviewState: {
      verdict: 'comment-only',
      blockingFindingState: 'known',
      blockingFindingCount: 0,
      nonBlockingFindingState: 'known',
      nonBlockingFindingCount: 0,
      ...overrides.reviewState,
    },
    prMetadata: {
      statusCheckRollup: [
        { __typename: 'CheckRun', name: REQUIRED_GATE, conclusion: 'SUCCESS' },
        { __typename: 'CheckRun', name: 'ci/test', status: 'IN_PROGRESS' },
      ],
      branchProtection: { requiredContexts: [REQUIRED_GATE, 'ci/test'] },
      ...overrides.prMetadata,
    },
    ...overrides,
  });
}

function flagValue(args, flag) {
  const idx = args.indexOf(flag);
  return idx === -1 ? undefined : args[idx + 1];
}

function kbCheckout(t, agents = { 'sample-writer': { permittedRepos: ['sample-kb'] } }, interactiveSourceAgent) {
  const root = mkdtempSync(join(tmpdir(), 'kb-closer-checkout-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'modules', 'worker-pool'), { recursive: true });
  writeFileSync(join(root, 'modules', 'worker-pool', 'kb-repos.json'),
    JSON.stringify({ repos: { 'sample-kb': {} }, sourceAgents: agents, interactiveSourceAgent }));
  resetKbRepositoryMemoForTesting();
  return { HQ_ROOT: root, AGENT_OS_ROOT: root, ADV_GATE_STATUS_CONTEXT: REQUIRED_GATE };
}

// Commit listings arrive through the same injected gh transport as every other read.
function withCommitReads(deps, messages) {
  const execFileImpl = deps.execFileImpl;
  return { ...deps, execFileImpl: async (cmd, args, options) => {
    if (cmd === 'gh' && args[0] === 'api' && String(args[1]).includes('/commits')) {
      return { stdout: messages.map((message, i) => JSON.stringify({
        sha: i === messages.length - 1 ? HEAD : String(i).repeat(40), parents: [], commit: { message } })).join('\n') };
    }
    return execFileImpl(cmd, args, options);
  } };
}

const trailer = agent => `Update notes\n\nKB-Source-Agent: ${agent}`;

test('KBCLOSE-01 a KB hammer dispatch is iq with the declared source agent', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'kb-closer-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const env = kbCheckout(t);
  const args = findingsRemediationArgs(rootDir);
  args.prMetadata = { ...args.prMetadata, statusCheckRollup: [], branchProtection: { requiredContexts: [] },
    noRequiredChecksProven: true };
  const deps = withCommitReads(testDeps(), [trailer('sample-writer')]);
  for (const overrides of [
    { noRequiredChecksProven: false },
    { branchProtection: { requiredContexts: ['ci/test'] } },
    { statusCheckRollup: [{ name: 'ci/test', status: 'IN_PROGRESS' }] },
    { statusCheckRollup: [{ name: 'ci/test', conclusion: 'FAILURE' }] },
  ]) {
    const refused = await maybeDispatchAmaCloser({ ...args, ...deps, env,
      prMetadata: { ...args.prMetadata, ...overrides } });
    assert.equal(refused.dispatched, false, JSON.stringify(refused));
    assert.equal(testCalls(deps).filter(call => call.args[0] === 'dispatch').length, 0);
  }
  const result = await maybeDispatchAmaCloser({ ...args, ...deps, env,
    resolveOsgRemediatorRouteImpl: async () => assert.fail('KB takes no pooled code route') });
  assert.equal(result.dispatched, true, JSON.stringify(result));
  const dispatch = testCalls(deps).find(call => call.args[0] === 'dispatch');
  assert.equal(flagValue(dispatch.args, '--worker-class'), 'iq');
  assert.equal(flagValue(dispatch.args, '--task-kind'), 'coding');
  assert.equal(flagValue(dispatch.args, '--kb-source-agent'), 'sample-writer');
  assert.equal(flagValue(dispatch.args, '--completion-shape'), 'decision-only');
  assert.equal(flagValue(dispatch.args, '--required-outcome'), 'terminal-audit');
});

test('KBCLOSE-01 an ambiguous KB source agent holds for an operator and dispatches nothing', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'kb-closer-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const env = kbCheckout(t, { 'sample-writer': { permittedRepos: ['sample-kb'] },
    'other-writer': { permittedRepos: ['sample-kb'] } }, 42);
  const args = findingsRemediationArgs(rootDir);
  const deps = withCommitReads(testDeps(), [trailer('sample-writer'), trailer('other-writer')]);
  const result = await maybeDispatchAmaCloser({ ...args, ...deps, env });
  assert.equal(result.dispatched, false);
  assert.equal(result.reason, 'batch-kb-source-agent-unattributable');
  assert.equal(result.needsOperator, true);
  assert.equal(testCalls(deps).filter(call => call.args[0] === 'dispatch').length, 0);
  assert.equal(readAmaCloserDispatchRecord(rootDir, { repo: KB_REPO, prNumber: 404, headSha: HEAD })?.state ?? 'no-dispatch', 'no-dispatch');
});

test('a missing KB trailer reports the reviewed head once without using a round', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'kb-closer-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const env = { ...kbCheckout(t, undefined, ' sample-writer '), ALERT_CHANNEL: 'telegram', ALERT_TO: 'fixture-target' };
  const args = findingsRemediationArgs(rootDir);
  const deps = withCommitReads(testDeps(), ['Missing trailer', 'Also missing']);
  const comments = [], alerts = new Map();
  let commentReads = 0;
  const execute = deps.execFileImpl;
  deps.execFileImpl = async (cmd, argv, options) => {
    if (cmd === 'gh' && argv[0] === 'pr' && argv.includes('state,headRefOid,baseRefName,headRefName')) {
      return { stdout: JSON.stringify({ state: 'OPEN', headRefOid: HEAD, baseRefName: 'main', headRefName: 'topic' }) };
    }
    if (cmd === 'gh' && argv[0] === 'api' && argv[1].includes('/issues/404/comments')) {
      if (argv.includes('POST')) comments.push(argv.find(arg => arg.startsWith('body=')).slice(5));
      else commentReads += 1;
      return { stdout: comments.map(body => JSON.stringify(body)).join('\n') };
    }
    return execute(cmd, argv, options);
  };
  deps.deliverAlertImpl = async (text, options) => {
    assert.equal(options.env.ALERT_TO, 'fixture-target');
    assert.equal(options.event, 'ama_closer.kb_attribution_refused');
    alerts.set(options.payload.headSha, text);
  };
  for (let i = 0; i < 2; i++) {
    const result = await maybeDispatchAmaCloser({ ...args, ...deps, env });
    assert.equal(result.dispatched, false);
    assert.equal(result.reason, 'batch-kb-source-agent-unattributable');
  }
  assert.equal(comments.length, 1);
  assert.equal(commentReads, 1);
  assert.match(comments[0], /PR_HEAD_REF='refs\/heads\/topic'/u);
  assert.match(comments[0], /will not be auto-remediated/);
  assert.match(comments[0], /KB_AGENT='sample-writer'/u);
  assert.ok(comments[0].includes('0'.repeat(40)) && comments[0].includes(HEAD));
  assert.ok(comments[0].includes(`git fetch 'https://github.com/${KB_REPO}.git' "$PR_BASE"`));
  assert.match(comments[0], /rebase --rebase-merges --exec .*git interpret-trailers.* FETCH_HEAD &&/);
  assert.match(alerts.get(HEAD), /Affected commits/);
  assert.equal(summarizePRRemediationLedger(rootDir, { repo: KB_REPO, prNumber: 404 }).completedRoundsForPR, 0);
});

test('KBCLOSE-01 a code repository keeps its code worker class', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'kb-closer-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const env = kbCheckout(t);
  const args = findingsRemediationArgs(rootDir);
  args.dispatchContext.repo = 'sample/sample-service';
  const deps = testDeps();
  const result = await maybeDispatchAmaCloser({ ...args, ...deps, env,
    resolveOsgRemediatorRouteImpl: async ({ current }) => current });
  assert.equal(result.dispatched, true, JSON.stringify(result));
  const dispatch = testCalls(deps).find(call => call.args[0] === 'dispatch');
  assert.equal(flagValue(dispatch.args, '--worker-class'), 'hammer');
  assert.equal(flagValue(dispatch.args, '--task-kind'), 'merge');
  assert.equal(dispatch.args.includes('--kb-source-agent'), false);
});

function testCalls(deps) { return deps.calls; }
