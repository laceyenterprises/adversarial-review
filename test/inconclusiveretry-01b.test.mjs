// INCONCLUSIVERETRY-01b: closer infrastructure failures become owned retries
// and never spend the closer budget. Synthetic fixtures only.
import './helpers/dispatch-read-fixture.mjs';
import './helpers/rate-limit-state-isolation.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';

import { maybeDispatchAmaCloser } from './helpers/closer-dispatch-fixture.mjs';
import { readAmaCloserDispatchRecord,
  updateAmaCloserDispatchRecord } from '../src/ama/dispatch-closer.mjs';
import { recordHammerPhase } from '../src/ama/hammer-outcome.mjs';
import { beginReviewerPass, completeReviewerPass } from '../src/reviewer-pass-tokens.mjs';
import { readAmaAuditEntry } from '../src/ama/audit.mjs';
import { recordHammerProgress } from '../src/ama/hammer-progress.mjs';
import { COMPANION_PR_MISSING, LIVE_PACK_OPERATOR_EDIT, setUnregisteredStopCodeSink, UNREGISTERED_STOP_CODE } from '../src/ama/hammer-stop-origin.mjs';
import { runHammerController } from '../src/ama/hammer-controller.mjs';
import { CloserCorrectionRequired, recordHammerEarlyFailure } from '../src/ama/hammer-terminal-audit.mjs';
import { updateAmaCloserLease } from '../src/ama/closer-lease.mjs';
import { readHammerRetryCapLedger, recordHammerRetryDispatch } from '../src/ama/hammer-retry-cap.mjs';
import { readCloserNoDeliveryLedger } from '../src/ama/closer-no-delivery.mjs';
import { CLOSER_INCONCLUSIVE_RETRY_DEFAULTS, auditedCloserHeadPark, classifyCloserOutcome,
  closerInconclusiveRetryDelayMs, closerInconclusiveRetryFilePath,
  closerInconclusiveRetryPolicy, evaluateCloserInconclusiveRetryGate, readCloserInconclusiveRetries,
  recordCloserInconclusiveRetry } from '../src/ama/closer-inconclusive-retry.mjs';
import { escalateClosureBudget, refundInconclusiveExhaustion } from '../src/ama/closure-budget-escalation.mjs';
import { observeClosureWait } from '../src/ama/closure-wait.mjs';
import { loadConfig } from '../src/config-loader.mjs';
import { summarizePRRemediationLedger } from '../src/follow-up-jobs.mjs';

const REPO = 'synthetic/repo';
const PR = 42;
const HEAD = 'c'.repeat(40);
const OTHER = 'd'.repeat(40);
const quiet = { log() {}, info() {}, warn() {}, error() {} };

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'inconclusiveretry-01b-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

const INCONCLUSIVE = [
  { reason: 'dispatch-phase-scripts-missing' },
  { reason: 'endpoint-bootstrap-failed' },
  { reason: 'head-context-failed' },
  { reason: 'head-context-timeout' },
  { reason: 'validation-environment-failed' },
  { reason: 'checkout-timeout' },
  { reason: 'github-unreachable' },
  { reason: 'pr-mergeability-unknown' },
  { reason: 'github-gate-read-failed' },
  { failureClass: 'spawn_never_registered' },
  { failureClass: 'worker_never_started' },
  { failureClass: 'provision_failed' },
  { failureClass: 'checkout_failed' },
  { reason: 'unknown', failureClass: 'endpoint_bootstrap_failed' },
];
const REAL = [
  'blocking-findings-present', 'findings-unresolved', 'targeted-validation-failed', 'validation-failed',
  'github-gate-red', 'reversal-not-authorized', 'ham-commit-identity-unlinked', 'review-evidence-invalid',
  'stale-review-head', 'head-changed', 'merge-refused', 'checkout-failed', 'public-identity-refused',
];

test('classifier: every inconclusive reason code is an owned retry, every real refusal stays real', () => {
  for (const input of INCONCLUSIVE) assert.equal(classifyCloserOutcome(input).kind, 'inconclusive', JSON.stringify(input));
  for (const reason of REAL) {
    assert.equal(classifyCloserOutcome({ reason }).kind, 'real', reason);
    assert.equal(classifyCloserOutcome({ reason, failureClass: 'worker_never_started' }).kind, 'real',
      `a recorded world refusal outranks the launch class: ${reason}`);
  }
  assert.equal(classifyCloserOutcome({ reason: 'some free-text exit' }).kind, 'real', 'unknown stays counted');
  assert.equal(classifyCloserOutcome({}).kind, 'real');
});

test('owned retry record: owner, attempt, next time, reason; backoff from N; idempotent per launch', t => {
  const root = scratch(t), identity = { repo: REPO, prNumber: PR };
  const policy = closerInconclusiveRetryPolicy({ closerInconclusiveRetry: { surfaceAfterAttempts: 2,
    backoffBaseMs: 60_000, backoffMaxMs: 150_000 } });
  assert.deepEqual([1, 2, 3, 4, 5].map(n => closerInconclusiveRetryDelayMs(n, policy)), [0, 60_000, 120_000, 150_000, 150_000]);
  assert.deepEqual(closerInconclusiveRetryPolicy({ closerInconclusiveRetry: { surfaceAfterAttempts: 0, backoffBaseMs: 'x' } }),
    CLOSER_INCONCLUSIVE_RETRY_DEFAULTS, 'invalid tunables fall back to defaults');
  const now = '2026-11-01T00:00:00.000Z';
  for (let attempt = 1; attempt <= 3; attempt++) {
    const owned = recordCloserInconclusiveRetry(root, identity, { headSha: HEAD, launchRequestId: `lrq_s-${attempt}`,
      reason: 'checkout-timeout', now, policy });
    assert.equal(owned.recorded, true);
    assert.equal(owned.entry.owner, 'watcher');
    assert.equal(owned.entry.attempt, attempt);
    assert.equal(owned.entry.reason, 'checkout-timeout');
    assert.equal(owned.entry.deadline, owned.entry.nextAttemptAt);
    assert.equal(recordCloserInconclusiveRetry(root, identity, { headSha: HEAD, launchRequestId: `lrq_s-${attempt}`,
      reason: 'checkout-timeout', now, policy }).reason, 'already-recorded');
  }
  const doc = readCloserInconclusiveRetries(root, identity);
  assert.equal(evaluateCloserInconclusiveRetryGate(doc, { headSha: HEAD, now }).retryAfterMs, 120_000);
  assert.equal(evaluateCloserInconclusiveRetryGate(doc, { headSha: HEAD, now: '2026-11-01T00:02:00.000Z' }).wait, false);
  assert.equal(evaluateCloserInconclusiveRetryGate(doc, { headSha: OTHER, now }).entry, null, 'keyed by exact head');
});

test('config loader exposes the tunable with defaults', t => {
  const root = scratch(t);
  const cfg = loadConfig({ topPath: join(root, 'missing.yaml'), env: {} }).getMergeAuthorityConfig();
  assert.deepEqual(cfg.closerInconclusiveRetry, { surfaceAfterAttempts: 3, backoffBaseMs: 300_000, backoffMaxMs: 3_600_000 });
});

test('retry gate enforces the same backoff for ISO and numeric timestamps', () => {
  const due = Date.parse('2026-11-01T00:02:00.000Z');
  const entry = { nextAttemptAt: new Date(due).toISOString() };
  const doc = { heads: { [HEAD]: entry } };
  for (const offset of [-60_000, 0, 60_000]) {
    const nowMs = due + offset;
    for (const now of [nowMs, new Date(nowMs).toISOString()]) {
      const result = evaluateCloserInconclusiveRetryGate(doc, { headSha: HEAD, now });
      assert.equal(result.wait, offset < 0);
      assert.equal(result.retryAfterMs, Math.max(0, -offset));
      assert.equal(result.entry, entry);
    }
  }
});

function dispatchArgs(root, dispatchedAt, overrides = {}) {
  const user = userInfo().username;
  return {
    guardStackedBaseImpl: async () => null,
    reviewState: { verdict: 'comment-only', reviewCycleExhausted: true, headSha: HEAD, riskClass: 'low',
      remediationPending: false, blockingFindingState: 'known', blockingFindingCount: 0,
      nonBlockingFindingState: 'known', nonBlockingFindingCount: 0, prAuthor: 'synthetic-builder',
      ...overrides.reviewState },
    prMetadata: { prNumber: PR, headSha: HEAD, isOpen: true, isDraft: false, mergeableState: 'MERGEABLE',
      labels: [], author: 'synthetic-builder', branchProtection: { requiredContexts: [] },
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' }],
      ...overrides.prMetadata },
    cfg: { enabled: true, workerClass: 'hammer', mergeMethod: 'squash', branchProtection: { required: false },
      eligibility: { riskClasses: ['low'], highRiskRequiresTwoKey: false } },
    dispatchContext: { rootDir: root, repo: REPO, prUrl: `https://github.com/${REPO}/pull/${PR}`,
      reviewedSha: HEAD, riskClass: 'low', requiredGateContext: 'synthetic/gate', reviewedBy: 'synthetic-reviewer',
      reviewer: 'codex', parentSession: 'synthetic-session', hqPath: '/bin/hq-synthetic', hqRoot: join(root, 'hq'),
      hqOwnerUser: user, currentUser: user, dispatchedAt, closerTokenRollupPollDelaysMs: [],
      livePrProbeImpl: async () => ({ state: 'OPEN', headBranchExists: true, headRefName: 'synthetic-branch' }) },
  };
}

// Each closer exits with the PR open and no terminal audit; its own last-phase
// receipt names the stop it reached.
function harness(root, lastPhase, endedStatus = 'failed') {
  const state = { launches: 0, ended: null, alerts: [], earlierEnded: new Set(), failureClasses: new Map() };
  const deps = {
    deliverAlertImpl: async (message, options) => { state.alerts.push({ message, options }); },
    execFileImpl: async (_cmd, argv) => {
      if (argv[0] === 'dispatch' && argv[1] === 'status') return { stdout: JSON.stringify({ status: endedStatus }) };
      if (argv[0] === 'dispatch') {
        state.launches++;
        return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${PR}`, launchRequestId: `lrq_synthetic-${state.launches}`,
          dispatchId: `dispatch_synthetic-${state.launches}` }) };
      }
      return { stdout: '{}' };
    },
    readLaunchRequestStatusImpl: ({ launchRequestId }) => ({ ok: true, row: launchRequestId === state.ended || state.earlierEnded.has(launchRequestId)
      ? { status: endedStatus, failure_class: state.failureClasses.get(launchRequestId)
        ?? (endedStatus === 'failed' ? 'no_work_done' : undefined) }
      : { status: 'running' } }),
    readTemplateImpl: () => 'hammer <<PR_URL>> <<REVIEWED_SHA>> <<TARGET_REMEDIATION_SHA>> <<AMA_TRAILERS>>',
    writeFileImpl: () => {},
    resolveCloserDispatchHarnessImpl: async ({ workerClass }) => ({ workerClass, fellBack: false }),
    readPullRequestStateImpl: () => null,
    readBuildCompletionSignalForPrImpl: () => ({ ok: false, reason: 'missing-build-completion-signal' }),
    readBuildCompletionProducerEvidenceImpl: () => ({ ok: false, reason: 'missing-build-completion-producer-evidence' }),
    fetchPullRequestRollupImpl: async () => ({ state: 'OPEN', comments: [] }),
    logger: quiet,
  };
  const identity = { repo: REPO, prNumber: PR, headSha: HEAD };
  const endCurrent = (phase = lastPhase, failureClass, headSha = HEAD) => {
    const launchIdentity = { ...identity, headSha };
    const record = readAmaCloserDispatchRecord(root, launchIdentity);
    const runId = `wrun_synthetic-${state.launches}`;
    updateAmaCloserDispatchRecord(root, launchIdentity, current => ({ ...current, workerRunId: runId }));
    if (phase) recordHammerPhase(phase, { env: { HAM_HQ_ROOT: join(root, 'hq'),
      HQ_LAUNCH_REQUEST_ID: record.launchRequestId, HQ_WORKER_RUN_ID: runId } });
    if (failureClass) state.failureClasses.set(record.launchRequestId, failureClass);
    if (state.ended) state.earlierEnded.add(state.ended);
    state.ended = record.launchRequestId;
  };
  return { state, deps, endCurrent, identity };
}

const minutes = n => new Date(Date.parse('2026-11-01T00:00:00Z') + n * 60_000).toISOString();

test('repeated unfinished rebases use the existing owned backoff and keep only the live launch charged', async t => {
  const root = scratch(t);
  const { state, deps, endCurrent, identity } = harness(root, null);
  const run = minute => maybeDispatchAmaCloser({
    ...dispatchArgs(root, minutes(minute), { prMetadata: { mergeableState: 'CONFLICTING' } }), ...deps,
  });
  assert.equal((await run(0)).dispatched, true);
  for (const attempt of [1, 2, 3, 4]) {
    const now = attempt * 20;
    endCurrent();
    recordHammerEarlyFailure('needs-rebase-repair', { env: {
      HAM_HQ_ROOT: join(root, 'hq'), HAM_REPO: REPO, HAM_PR_NUMBER: String(PR),
      HAM_TARGET_REMEDIATION_SHA: HEAD, HQ_LAUNCH_REQUEST_ID: state.ended,
    } });
    const result = await run(now);
    if (attempt < 3) {
      assert.equal(result.dispatched, true, JSON.stringify(result));
    } else {
      const delay = 5 * 2 ** (attempt - 3);
      assert.equal(result.reason, 'closer-inconclusive-retry-backoff', JSON.stringify(result));
      assert.deepEqual(result.ownedRetry, { owner: 'watcher', reason: 'needs-rebase-repair', attempt,
        nextAttemptAt: minutes(now + delay), deadline: minutes(now + delay) });
      assert.equal(readHammerRetryCapLedger(root, identity).attemptCount, 0);
      assert.equal((await run(now + delay - 1)).reason, 'closer-inconclusive-retry-backoff');
      assert.equal(state.launches, attempt);
      assert.equal((await run(now + delay)).dispatched, true);
    }
    assert.equal(readHammerRetryCapLedger(root, identity).attemptCount, 1);
  }
  assert.equal(state.launches, 5);
  assert.deepEqual(readCloserNoDeliveryLedger(root, identity).heads, {});
});

test('live-pack operator custody stops the closer on the audited head', async t => {
  const root = scratch(t);
  const { state, deps, endCurrent } = harness(root, null, 'succeeded');
  const run = at => maybeDispatchAmaCloser({ ...dispatchArgs(root, minutes(at)), ...deps });
  assert.match(readFileSync(new URL('../templates/hammer-prompt.md', import.meta.url), 'utf8'),
    /hammer-terminal-audit\.mjs" --final live-pack-operator-edit <head-sha>/);
  assert.equal((await run(0)).dispatched, true);
  endCurrent();
  recordHammerEarlyFailure(LIVE_PACK_OPERATOR_EDIT, { final: true, env: {
    HAM_HQ_ROOT: join(root, 'hq'), HAM_REPO: REPO, HAM_PR_NUMBER: String(PR),
    HAM_TARGET_REMEDIATION_SHA: HEAD, HQ_LAUNCH_REQUEST_ID: state.ended,
  } });
  const stop = readAmaAuditEntry(join(root, 'hq'), REPO, PR, HEAD).attempts.at(-1);
  assert.equal(stop.stopOrigin, 'world');
  assert.equal(stop.continuation, undefined);
  for (const at of [20, 40, 120]) {
    const held = await run(at);
    assert.equal(held.reason, LIVE_PACK_OPERATOR_EDIT, JSON.stringify(held));
    assert.equal(held.needsOperator, true);
    assert.equal(held.skipMergeAgent, true);
  }
  assert.equal(state.launches, 1);
});

test('live-pack audit parking requires an exact head and ignores diagnostic suffixes', () => {
  const attempts = [{
    outcome: 'failed-without-merge',
    reason: `${LIVE_PACK_OPERATOR_EDIT}:projects/example/SPEC.md`,
  }];
  assert.equal(auditedCloserHeadPark(null, undefined), null);
  assert.equal(auditedCloserHeadPark({ attempts }, undefined), null);
  assert.equal(auditedCloserHeadPark({ headSha: HEAD, attempts }, HEAD), LIVE_PACK_OPERATOR_EDIT);
  assert.equal(auditedCloserHeadPark({ headSha: HEAD, attempts }, OTHER), null);
});

test('three matching unknown stops across heads page once and block a fourth launch', async t => {
  const root = scratch(t);
  const { state, deps, endCurrent, identity } = harness(root, null, 'succeeded');
  t.after(setUnregisteredStopCodeSink(() => {}));
  const retryEvents = [];
  deps.logger = { ...quiet, info(message) {
    if (message.startsWith('{')) {
      const event = JSON.parse(message);
      if (event.event === 'ama_closer.inconclusive_owned_retry') retryEvents.push(event);
    }
  } };
  const readStatus = deps.readLaunchRequestStatusImpl;
  let priorProbe;
  let priorProbes = 0;
  deps.readLaunchRequestStatusImpl = options => {
    if (options.includeRetryChain && options.launchRequestId === state.ended) {
      priorProbes++;
      if (priorProbe) return priorProbe;
    }
    return readStatus(options);
  };
  const run = (at, head) => {
    const args = dispatchArgs(root, minutes(at), { reviewState: { headSha: head }, prMetadata: { headSha: head } });
    args.dispatchContext.reviewedSha = head;
    return maybeDispatchAmaCloser({ ...args, ...deps });
  };
  const heads = [HEAD, OTHER, 'e'.repeat(40), 'f'.repeat(40)];
  for (const [i, head] of heads.slice(0, 3).entries()) {
    if (i > 0) {
      const paced = await run(i * 30 - 15, head);
      assert.equal(paced.reason, 'closer-inconclusive-retry-backoff', JSON.stringify(paced));
      assert.equal(paced.ownedRetry.attempt, i);
    }
    const launched = await run(i * 30, head);
    assert.equal(launched.dispatched, true, JSON.stringify(launched));
    endCurrent(null, undefined, head);
    recordHammerEarlyFailure(`synthetic-unknown-stop:detail-${i}`, { final: true, env: {
      HAM_HQ_ROOT: join(root, 'hq'), HAM_REPO: REPO, HAM_PR_NUMBER: String(PR),
      HAM_TARGET_REMEDIATION_SHA: head, HQ_LAUNCH_REQUEST_ID: state.ended,
    } });
  }
  // The controller has released its active lease, but the ledger can still
  // be settling. Exercise prior-series reconciliation without the lease probe.
  updateAmaCloserLease({ rootDir: root, ...identity, headSha: heads[2], status: 'terminal',
    terminalOutcome: 'failed-without-merge', now: minutes(79) });
  for (const [offset, probe] of [
    { ok: false },
    { ok: true, row: { status: 'running' } },
    { ok: true, row: { status: 'failed' }, retryChainUnreadable: true },
    { ok: true, row: { status: 'failed' }, liveRetryLaunchRequestId: 'lrq_retry' },
  ].entries()) {
    priorProbe = probe;
    const held = await run(80 + offset, heads[3]);
    assert.equal(held.reason, 'dispatch-status-unknown', JSON.stringify(held));
    assert.equal(held.recoveryWait, true);
    assert.equal(state.launches, 3);
    assert.equal(readCloserInconclusiveRetries(root, identity).prStop.attempt, 2);
  }
  priorProbe = null;
  const probesBeforeSettlement = priorProbes;
  for (const at of [90, 120]) {
    const held = await run(at, heads[3]);
    assert.equal(held.reason, 'closer-pr-stop-repeated', JSON.stringify(held));
    assert.equal(held.needsOperator, true);
    assert.equal(held.skipMergeAgent, true);
  }
  assert.equal(priorProbes, probesBeforeSettlement + 1, 'a recorded prior stop needs no further ledger probe');
  assert.equal(state.launches, 3);
  assert.equal(state.alerts.filter(alert => alert.options?.event === 'ama_closer.inconclusive_retry_surfaced').length, 1);
  const doc = readCloserInconclusiveRetries(root, identity);
  assert.deepEqual(retryEvents.map(event => event.attempt), [1, 2, 3]);
  assert.equal(retryEvents.at(-1).stopCode, 'synthetic-unknown-stop');
  assert.equal(retryEvents.at(-1).nextAttemptAt, doc.prStop.nextAttemptAt);
  assert.equal(doc.prStop.attempt, 3);
  assert.ok(doc.prStop.surfacedAt);
  assert.deepEqual(Object.values(doc.heads).map(entry => entry.attempt), [1, 1, 1]);

  // The runtime owner's re-drive removes only the PR hold and keeps receipts.
  delete doc.prStop;
  writeFileSync(closerInconclusiveRetryFilePath(root, identity), JSON.stringify(doc));
  assert.equal((await run(150, heads[3])).dispatched, true);
  assert.equal(state.launches, 4);
});

test('a changed original stop code resets PR counting; a revision releases the park', t => {
  const root = scratch(t), identity = { repo: REPO, prNumber: PR };
  const now = minutes(20);
  const policy = closerInconclusiveRetryPolicy({ closerInconclusiveRetry: { surfaceAfterAttempts: 2 } });
  const stop = (launchRequestId, originalReason) => recordCloserInconclusiveRetry(root, identity, {
    headSha: HEAD, launchRequestId, originalReason, reason: UNREGISTERED_STOP_CODE, policy,
    now, reviewServiceRevision: 'synthetic-before',
  });
  stop('synthetic-1', 'unknown-a');
  stop('synthetic-2', 'unknown-b');
  assert.equal(readCloserInconclusiveRetries(root, identity).prStop.attempt, 1);
  stop('synthetic-3', 'unknown-b:new-diagnostic');
  const incomplete = stop('synthetic-without-code', undefined);
  assert.equal(incomplete.prStop, null);
  const doc = readCloserInconclusiveRetries(root, identity);
  assert.equal(evaluateCloserInconclusiveRetryGate(doc, { headSha: OTHER, now,
    reviewServiceRevision: 'synthetic-before' }).parked, true);
  assert.equal(evaluateCloserInconclusiveRetryGate(doc, { headSha: OTHER, now,
    reviewServiceRevision: 'synthetic-after' }).entry, null);
});

test('an unwritable unregistered-stop retry record holds and pages once for the head', async t => {
  const root = scratch(t);
  const { state, deps, endCurrent, identity } = harness(root, null, 'succeeded');
  const run = at => maybeDispatchAmaCloser({ ...dispatchArgs(root, minutes(at)), ...deps });
  assert.equal((await run(0)).dispatched, true);
  endCurrent();
  recordHammerEarlyFailure('synthetic-unregistered-deferral', { final: true, env: {
    HAM_HQ_ROOT: join(root, 'hq'), HAM_REPO: REPO, HAM_PR_NUMBER: String(PR),
    HAM_TARGET_REMEDIATION_SHA: HEAD, HQ_LAUNCH_REQUEST_ID: state.ended,
  } });
  const retryDir = dirname(closerInconclusiveRetryFilePath(root, identity));
  mkdirSync(retryDir, { recursive: true });
  chmodSync(retryDir, 0o500);
  try {
    for (const at of [15, 20]) {
      const held = await run(at);
      assert.equal(held.reason, 'retry-record-unwritable', JSON.stringify(held));
      assert.equal(held.needsOperator, true);
    }
    const notices = state.alerts.filter(alert => alert.options?.event === 'ama_closer.inconclusive_retry_record_unwritable');
    assert.equal(notices.length, 1);
    assert.deepEqual(notices[0].options.payload, { repo: REPO, prNumber: PR, headSha: HEAD });
    assert.equal(state.launches, 1);
  } finally {
    chmodSync(retryDir, 0o700);
  }
  assert.equal((await run(25)).reason, 'closer-inconclusive-retry-backoff');
});

for (const wake of ['merge', 'gitlink']) test(`a missing companion holds closer admission until ${wake} and admits one successor`, async t => {
  const root = scratch(t);
  const { state, deps, endCurrent, identity } = harness(root, COMPANION_PR_MISSING, 'succeeded');
  const companion = { repo: 'synthetic/component', branch: 'topic/component', submodulePath: 'deps/component',
    baseGitlinkSha: 'a'.repeat(40) };
  let pull = null;
  let gitlink = 'b'.repeat(40);
  let baseSha = OTHER;
  const calls = [];
  const ordinaryExec = deps.execFileImpl;
  deps.execFileImpl = async (cmd, argv, options) => {
    if (cmd === 'gh' && argv[0] === 'api') {
      calls.push(argv[1]);
      if (argv[1] === 'repos/synthetic/component/pulls?head=synthetic%3Atopic%2Fcomponent&state=all') {
        return { stdout: JSON.stringify(pull ? [pull] : []) };
      }
      if (argv[1] === 'repos/synthetic/component/pulls/8') return { stdout: JSON.stringify(pull) };
      if (argv[1] === `repos/synthetic/repo/contents/deps/component?ref=${baseSha}`) {
        return { stdout: JSON.stringify({ sha: gitlink, submodule_git_url: 'https://github.com/synthetic/component.git' }) };
      }
    }
    return ordinaryExec(cmd, argv, options);
  };
  const run = at => maybeDispatchAmaCloser({ ...dispatchArgs(root, minutes(at), { prMetadata: { baseSha } }), ...deps });
  const recordStop = () => recordHammerEarlyFailure(COMPANION_PR_MISSING, { companionWait: companion, final: true, env: {
    HAM_HQ_ROOT: join(root, 'hq'), HAM_REPO: REPO, HAM_PR_NUMBER: String(PR),
    HAM_TARGET_REMEDIATION_SHA: HEAD, HQ_LAUNCH_REQUEST_ID: state.ended, HQ_WORKER_RUN_ID: `wrun_synthetic-${state.launches}`,
  } });
  assert.equal((await run(0)).dispatched, true);
  endCurrent();
  recordStop();
  const held = await run(15);
  assert.equal(held.reason, 'waiting-on-companion');
  assert.equal(held.hammerStop.companionWait.branch, companion.branch);
  assert.equal(held.hammerStop.companionWait.repo, companion.repo);
  assert.equal(held.hammerStop.companionWait.verifiedBaseGitlinkSha, gitlink);
  pull = { number: 8, state: 'open', head: { ref: companion.branch, repo: { full_name: companion.repo } } };
  assert.equal((await run(20)).reason, 'waiting-on-companion');
  assert.equal((await run(25)).hammerStop.companionWait.prNumber, 8, JSON.stringify(calls));
  assert.equal(state.launches, 1);
  const advanced = dispatchArgs(root, minutes(26), { prMetadata: { headSha: OTHER, baseSha: OTHER },
    reviewState: { headSha: OTHER } });
  advanced.dispatchContext.reviewedSha = OTHER;
  assert.equal((await maybeDispatchAmaCloser({ ...advanced, ...deps })).reason, 'waiting-on-companion');
  assert.equal(state.launches, 1);
  if (wake === 'merge') pull = { ...pull, state: 'closed', merged_at: minutes(27) };
  else {
    baseSha = 'e'.repeat(40);
    gitlink = OTHER;
  }
  const released = await run(30);
  assert.equal(released.dispatched, true, JSON.stringify(released));
  assert.equal(readAmaCloserDispatchRecord(root, identity).launchRequestId, 'lrq_synthetic-2');
  await run(35);
  assert.equal(state.launches, 2);
  const ledger = readHammerRetryCapLedger(root, identity);
  assert.equal(ledger.lifetimeAttemptCount, 2);
  assert.equal(Object.values(ledger.dispatchCharges).some(charge => charge.companionWaitRefund), false);
  if (wake === 'gitlink') {
    endCurrent();
    recordStop();
    assert.equal((await run(45)).reason, 'waiting-on-companion');
    assert.equal(state.launches, 2);
  }
});

test('corrupt retry evidence blocks repeated ended validation retries and pages once', async t => {
  const root = scratch(t);
  const { state, deps, endCurrent, identity } = harness(root, 'canonical-validation-deferred');
  const run = at => maybeDispatchAmaCloser({ ...dispatchArgs(root, minutes(at)), ...deps });
  const path = closerInconclusiveRetryFilePath(root, identity);
  mkdirSync(dirname(path), { recursive: true });
  assert.equal((await run(0)).dispatched, true);
  for (const firstPass of [1, 4]) {
    endCurrent();
    recordHammerEarlyFailure('canonical-validation-deferred', { env: { HAM_HQ_ROOT: join(root, 'hq'),
      HAM_REPO: REPO, HAM_PR_NUMBER: String(PR), HAM_TARGET_REMEDIATION_SHA: HEAD, HQ_LAUNCH_REQUEST_ID: state.ended } });
    writeFileSync(path, '{broken');
    for (const at of [firstPass, firstPass + 1]) {
      const result = await run(at);
      assert.equal(result.reason, 'retry-record-unreadable');
      assert.equal(result.recoveryWait, true);
      assert.equal(readFileSync(path, 'utf8'), '{broken');
    }
    if (firstPass === 1) {
      rmSync(path);
      assert.equal((await run(3)).dispatched, true);
    }
  }
  assert.equal(state.launches, 2);
  assert.equal(state.alerts.filter(alert => alert.options?.event === 'ama_closer.inconclusive_retry_record_unreadable').length, 1);
});

test('a validation deferral after publication schedules the live head and refunds the source launch', async t => {
  const root = scratch(t);
  const { state, deps, endCurrent, identity } = harness(root, 'canonical-validation-deferred');
  const run = (at, headSha) => {
    const args = dispatchArgs(root, at, { prMetadata: { headSha } });
    args.cfg.closerInconclusiveRetry = { surfaceAfterAttempts: 1, backoffBaseMs: 60_000 };
    return maybeDispatchAmaCloser({ ...args, ...deps });
  };
  assert.equal((await run(minutes(0), HEAD)).dispatched, true);
  endCurrent();
  const env = {
    HAM_HQ_ROOT: join(root, 'hq'), HAM_REPO: REPO, HAM_PR_NUMBER: String(PR),
    HAM_TARGET_REMEDIATION_SHA: HEAD, HQ_LAUNCH_REQUEST_ID: state.ended,
    HQ_WORKER_RUN_ID: `wrun_synthetic-${state.launches}`,
  };
  recordHammerProgress('remediation-pushed', { env, headSha: OTHER });
  recordHammerEarlyFailure('canonical-validation-deferred', { headSha: OTHER, env });
  const result = await run(minutes(1), OTHER);
  assert.equal(result.reason, 'closer-inconclusive-retry-backoff', JSON.stringify(result));
  const { heads } = readCloserInconclusiveRetries(root, identity);
  assert.equal(heads[OTHER].nextAttemptAt, minutes(2));
  assert.equal(heads[HEAD], undefined);
  assert.equal(readHammerRetryCapLedger(root, identity).attemptCount, 0);
});

test('validation deferral without matching publication proof leaves the externally advanced head unpaced', async t => {
  for (const auditHead of [HEAD, OTHER]) {
    const root = scratch(t);
    const { state, deps, endCurrent, identity } = harness(root, 'canonical-validation-deferred');
    const run = (at, headSha) => {
      const args = dispatchArgs(root, at, { prMetadata: { headSha } });
      args.cfg.closerInconclusiveRetry = { surfaceAfterAttempts: 1, backoffBaseMs: 60_000 };
      return maybeDispatchAmaCloser({ ...args, ...deps });
    };
    assert.equal((await run(minutes(0), HEAD)).dispatched, true);
    endCurrent();
    const env = { HAM_HQ_ROOT: join(root, 'hq'), HAM_REPO: REPO, HAM_PR_NUMBER: String(PR),
      HAM_TARGET_REMEDIATION_SHA: HEAD, HQ_LAUNCH_REQUEST_ID: state.ended,
      HQ_WORKER_RUN_ID: `wrun_synthetic-${state.launches}` };
    recordHammerEarlyFailure('canonical-validation-deferred', { headSha: auditHead, env });
    const result = await run(minutes(1), OTHER);
    assert.notEqual(result.reason, 'closer-inconclusive-retry-backoff', JSON.stringify(result));
    const { heads } = readCloserInconclusiveRetries(root, identity);
    assert.equal(heads[HEAD].nextAttemptAt, minutes(2));
    assert.equal(heads[OTHER], undefined);
  }
});

test('site 1: an inconclusive exit spends no budget or no-delivery key, surfaces once at N and stays owned', async t => {
  const root = scratch(t);
  const { state, deps, endCurrent, identity } = harness(root, 'endpoint-bootstrap-failed');
  const run = (at, overrides) => maybeDispatchAmaCloser({ ...dispatchArgs(root, at, overrides), ...deps });
  assert.equal((await run(minutes(0))).dispatched, true);
  // Five consecutive inconclusive exits: more than the CLOSERRETRY key bound
  // (2), the old self-error cap (3) and the series retry budget.
  let at = 0;
  for (let attempt = 1; attempt <= 5; attempt++) {
    endCurrent();
    at += 10;
    let result = await run(minutes(at));
    if (attempt >= 3) {
      assert.equal(result.dispatched, false, JSON.stringify(result));
      assert.equal(result.reason, 'closer-inconclusive-retry-backoff');
      assert.equal(result.recoveryWait, true);
      assert.notEqual(result.needsOperator, true, 'an owned retry is never a park');
      assert.deepEqual(Object.keys(result.ownedRetry).sort(), ['attempt', 'deadline', 'nextAttemptAt', 'owner', 'reason']);
      assert.equal(result.ownedRetry.owner, 'watcher');
      assert.equal(result.ownedRetry.reason, 'endpoint-bootstrap-failed');
      assert.equal(Date.parse(result.ownedRetry.nextAttemptAt) - Date.parse(minutes(at)), 5 * 60_000 * 2 ** (attempt - 3));
      at += 5 * 2 ** (attempt - 3);
      result = await run(minutes(at));
    }
    assert.equal(result.dispatched, true, `attempt ${attempt}: ${JSON.stringify(result)}`);
    const ledger = readHammerRetryCapLedger(root, identity);
    for (const key of ['attemptCount', 'targetAttemptCount', 'lifetimeAttemptCount']) {
      assert.equal(ledger[key], 1, `only the live replacement is charged (${key}, attempt ${attempt})`);
    }
  }
  assert.equal(state.launches, 6);
  assert.deepEqual(readCloserNoDeliveryLedger(root, identity).heads, {}, 'no CLOSERRETRY key was spent');
  const surfaced = state.alerts.filter(alert => alert.options?.event === 'ama_closer.inconclusive_retry_surfaced');
  assert.equal(surfaced.length, 1, 'surfaced once to the existing operator channel');
  assert.match(surfaced[0].message, /owner watcher retries at/);
  assert.match(surfaced[0].message, /no closer budget was spent/);
  const owned = readCloserInconclusiveRetries(root, identity).heads[HEAD];
  assert.equal(owned.attempt, 5);
  assert.ok(owned.surfacedAt);
});

test('site 1: a real refusal stays counted and takes no owned retry', async t => {
  const root = scratch(t);
  const { state, deps, endCurrent, identity } = harness(root, 'blocking-findings-present');
  const run = at => maybeDispatchAmaCloser({ ...dispatchArgs(root, at), ...deps });
  assert.equal((await run(minutes(0))).dispatched, true);
  endCurrent();
  await run(minutes(10));
  assert.equal(readCloserInconclusiveRetries(root, identity).heads[HEAD], undefined);
  const classes = readCloserNoDeliveryLedger(root, identity).heads[HEAD]?.classes || {};
  assert.equal(Object.values(classes).flatMap(entry => entry.attempts).length, 1, 'the real attempt spends its key');
  assert.equal(readHammerRetryCapLedger(root, identity).selfErrorRefunds, undefined, 'no inconclusive refund');
  assert.equal(state.alerts.filter(alert => alert.options?.event === 'ama_closer.inconclusive_retry_surfaced').length, 0);
});

test('site 1: an owned retry is an ordinary dispatch that re-evaluates the live head and closes nothing by itself', async t => {
  const root = scratch(t);
  const { state, deps, endCurrent } = harness(root, 'checkout-timeout');
  const run = (at, overrides) => maybeDispatchAmaCloser({ ...dispatchArgs(root, at, overrides), ...deps });
  assert.equal((await run(minutes(0))).dispatched, true);
  for (let attempt = 1; attempt <= 3; attempt++) { endCurrent(); await run(minutes(attempt * 10)); }
  assert.equal(state.launches, 3);
  // A closed PR gets no retry, backoff or not.
  const closed = await run(minutes(60), { prMetadata: { isOpen: false, state: 'CLOSED' } });
  assert.equal(closed.dispatched, false, JSON.stringify(closed));
  assert.notEqual(closed.reason, 'closer-inconclusive-retry-backoff');
  assert.equal(state.launches, 3);
  // After the backoff the retry re-runs eligibility against the live head:
  // a review of the old head does not match, so the shared merge predicate
  // (exact-head review, attestation, leases, required checks) cannot pass
  // on the record's say-so. The owned record only paces its own head.
  const moved = await run(minutes(61), { prMetadata: { headSha: OTHER } });
  assert.equal(moved.dispatched, true, JSON.stringify(moved));
  assert.equal(moved.eligibilityReasons.headMatch.current, OTHER);
  assert.equal(moved.eligibilityReasons.headMatch.ok, false);
  assert.equal(readCloserInconclusiveRetries(root, { repo: REPO, prNumber: PR }).heads[OTHER], undefined);
});

function exhaustedLedger(root, launches) {
  const identity = { repo: REPO, prNumber: PR };
  for (const launchRequestId of launches) {
    recordHammerRetryDispatch(root, identity, { jobKey: HEAD, headSha: HEAD, launchRequestId, now: minutes(0) });
  }
  return identity;
}

const R07 = { row: 'R07-stop', reason: 'retry-exhausted', head: HEAD };

test('exhaustion refunds use the current time when called without now', t => {
  const root = scratch(t);
  const identity = exhaustedLedger(root, ['lrq_default_time']);
  recordCloserInconclusiveRetry(root, identity, { headSha: HEAD, launchRequestId: 'lrq_default_time',
    reason: 'checkout-timeout', now: minutes(0) });
  const before = Date.now();
  const result = refundInconclusiveExhaustion({ rootDir: root, ...identity });
  const after = Date.now();
  assert.equal(result.recovered, true);
  assert.equal(result.refunded, 1);
  const ledger = readHammerRetryCapLedger(root, identity);
  for (const key of ['attemptCount', 'targetAttemptCount', 'lifetimeAttemptCount']) assert.equal(ledger[key], 0, key);
  const refundedAt = Date.parse(ledger.updatedAt);
  assert.ok(refundedAt >= before && refundedAt <= after, 'refund persists the current timestamp');
});

test('site 2: exhaustion reached only through inconclusive attempts does not exhaust', async t => {
  const root = scratch(t);
  const identity = exhaustedLedger(root, ['lrq_a', 'lrq_b']);
  for (const launchRequestId of ['lrq_a', 'lrq_b']) recordCloserInconclusiveRetry(root, identity,
    { headSha: HEAD, launchRequestId, reason: 'provision-failed', now: minutes(0) });
  let pages = 0;
  const result = await escalateClosureBudget({ result: { nextAction: R07 }, rootDir: root, ...identity,
    now: Date.parse(minutes(1)), observeWaitImpl: async () => { pages++; } });
  assert.equal(pages, 0);
  assert.equal(result.needsOperator, false);
  assert.equal(result.recoveryWait, true);
  assert.equal(result.ownedRetry.owner, 'watcher');
  assert.equal(result.inconclusiveExhaustion.refunded, 2);
  const ledger = readHammerRetryCapLedger(root, identity);
  for (const key of ['attemptCount', 'targetAttemptCount', 'lifetimeAttemptCount']) assert.equal(ledger[key], 0, key);
});

test('site 2: real exhaustion surfaces once with PR, reason and next action, and stays owned', async t => {
  const root = scratch(t);
  // CLOSERRETRYREFUND-01: the fault charge is refunded on its own first; the
  // two real charges still spend the budget and surface it.
  const identity = exhaustedLedger(root, ['lrq_real', 'lrq_real_2', 'lrq_infra']);
  recordCloserInconclusiveRetry(root, identity, { headSha: HEAD, launchRequestId: 'lrq_infra',
    reason: 'checkout-timeout', now: minutes(0) });
  const pages = [];
  const observeWaitImpl = options => observeClosureWait({ ...options,
    pageImpl: async message => { pages.push(message); } });
  const refunded = await escalateClosureBudget({ result: { nextAction: R07 }, rootDir: root, ...identity,
    now: Date.parse(minutes(0)), observeWaitImpl });
  assert.equal(refunded.needsOperator, false);
  assert.equal(refunded.inconclusiveExhaustion.reason, 'fault-charges-refunded');
  assert.equal(refunded.inconclusiveExhaustion.realAttempts, 2);
  for (let tick = 1; tick <= 3; tick++) {
    const result = await escalateClosureBudget({ result: { nextAction: R07 }, rootDir: root, ...identity,
      now: Date.parse(minutes(tick)), observeWaitImpl });
    assert.equal(result.needsOperator, true);
    assert.equal(result.operatorReason, 'closure-retry-exhausted');
    assert.equal(result.ownedRetry.owner, 'watcher');
    assert.match(result.ownedRetry.recommendedAction, /closer audit/);
    assert.equal(result.inconclusiveExhaustion.reason, 'real-attempts-spent-budget');
    assert.equal(result.reason, 'closure-retry-exhausted', 'typed terminal state, not a mismatch loop');
    assert.equal(result.closureTerminal.owner, 'operator');
  }
  assert.equal(pages.length, 1, 'surfaced once');
  assert.match(pages[0], new RegExp(`${REPO} PR ${PR}@${HEAD}`));
  assert.match(pages[0], /closure-retry-exhausted/);
  assert.match(pages[0], /recommended next action/);
  assert.equal(readHammerRetryCapLedger(root, identity).attemptCount, 2, 'real charges stay spent');
});

test('site 2: an open charge with no owner record is real; a refund helper error stays inconclusive', t => {
  const root = scratch(t);
  const identity = exhaustedLedger(root, ['lrq_x']);
  assert.equal(refundInconclusiveExhaustion({ rootDir: root, ...identity, now: Date.parse(minutes(1)) }).reason,
    'real-attempts-spent-budget');
  recordCloserInconclusiveRetry(root, identity, { headSha: HEAD, launchRequestId: 'lrq_x', reason: 'checkout-timeout', now: minutes(0) });
  const busy = refundInconclusiveExhaustion({ rootDir: root, ...identity, now: Date.parse(minutes(1)),
    refundImpl: () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } });
  assert.equal(busy.reason, 'refund-incomplete');
});

// (a)+(b): the closer's helper timed out under load (SIGALRM/SIGTERM), the
// controller recorded `controller-setup-failed`, the terminal audit asked for
// one correction (exit 21) and the run ended with launch status `succeeded`,
// having pushed and merged nothing.
test('a succeeded launch that pushed nothing after a helper timeout is an owned retry, never a terminal or a spent budget', async t => {
  const root = scratch(t);
  const { state, deps, identity } = harness(root, 'unused');
  deps.execFileImpl = (inner => async (cmd, argv) => (argv[0] === 'dispatch' && argv[1] === 'status'
    ? { stdout: '{"status":"succeeded"}' } : inner(cmd, argv)))(deps.execFileImpl);
  deps.readLaunchRequestStatusImpl = ({ launchRequestId }) => ({ ok: true,
    row: { status: launchRequestId === state.ended ? 'succeeded' : 'running' } });
  const run = at => maybeDispatchAmaCloser({ ...dispatchArgs(root, at), ...deps });
  assert.equal((await run(minutes(0))).dispatched, true);
  const results = [];
  for (let attempt = 1; attempt <= 4; attempt++) {
    const record = readAmaCloserDispatchRecord(root, identity);
    const runId = `wrun_synthetic-${state.launches}`;
    updateAmaCloserDispatchRecord(root, identity, current => ({ ...current, workerRunId: runId }));
    const env = { HAM_RUN_DIR: mkdtempSync(join(root, 'run-')), HAM_HQ_ROOT: join(root, 'hq'), HAM_REPO: REPO,
      HAM_PR_NUMBER: String(PR), HAM_TARGET_REMEDIATION_SHA: HEAD, HAM_REVIEWED_SHA: HEAD,
      HQ_LAUNCH_REQUEST_ID: record.launchRequestId, HQ_WORKER_RUN_ID: runId };
    assert.throws(() => recordHammerEarlyFailure('controller-setup-failed', { env, final: true }), CloserCorrectionRequired);
    // The run then ended; the worker pool reported `succeeded`.
    if (state.ended) state.earlierEnded.add(state.ended);
    state.ended = record.launchRequestId;
    updateAmaCloserLease({ rootDir: root, ...identity, status: 'terminal', terminalOutcome: 'failed-without-merge',
      now: minutes(attempt * 10) });
    let result = await run(minutes(attempt * 10));
    if (result.reason === 'closer-inconclusive-retry-backoff') {
      results.push(result);
      const launches = state.launches;
      const early = await run(new Date(Date.parse(result.ownedRetry.nextAttemptAt) - 1).toISOString());
      assert.equal(early.reason, 'closer-inconclusive-retry-backoff');
      assert.equal(state.launches, launches);
      result = await run(result.ownedRetry.nextAttemptAt);
    }
    assert.equal(result.dispatched, true, `attempt ${attempt}: ${JSON.stringify(result)}`);
    assert.notEqual(result.reason, 'closer-self-error-budget-exhausted');
    const ledger = readHammerRetryCapLedger(root, identity);
    for (const key of ['attemptCount', 'targetAttemptCount', 'lifetimeAttemptCount']) assert.equal(ledger[key], 1, key);
    assert.equal(summarizePRRemediationLedger(root, identity, { hqRoot: join(root, 'hq') }).completedRoundsForPR, 0);
  }
  assert.ok(results.every(result => result.needsOperator !== true && result.ownedRetry.reason === 'controller-setup-failed'));
  assert.equal(results.length, 2, 'attempts 3 and 4 wait for their backoff');
  assert.deepEqual(readCloserNoDeliveryLedger(root, identity).heads, {});
  assert.equal(readCloserInconclusiveRetries(root, identity).heads[HEAD].attempt, 4);
});

test('a succeeded launch that pushed nothing with a real recorded refusal stays terminal and counted', async t => {
  const root = scratch(t);
  const { state, deps, identity, endCurrent } = harness(root, 'findings-unresolved');
  deps.execFileImpl = (inner => async (cmd, argv) => (argv[0] === 'dispatch' && argv[1] === 'status'
    ? { stdout: '{"status":"succeeded"}' } : inner(cmd, argv)))(deps.execFileImpl);
  deps.readLaunchRequestStatusImpl = ({ launchRequestId }) => ({ ok: true,
    row: { status: launchRequestId === state.ended ? 'succeeded' : 'running' } });
  const run = at => maybeDispatchAmaCloser({ ...dispatchArgs(root, at), ...deps });
  assert.equal((await run(minutes(0))).dispatched, true);
  endCurrent();
  updateAmaCloserLease({ rootDir: root, ...identity, status: 'terminal', terminalOutcome: 'failed-without-merge', now: minutes(10) });
  await run(minutes(10));
  assert.equal(readCloserInconclusiveRetries(root, identity).heads[HEAD], undefined);
  assert.equal(Object.values(readCloserNoDeliveryLedger(root, identity).heads[HEAD]?.classes || {})
    .flatMap(entry => entry.attempts).length, 1);
});

test('a validation failure charges the round and reaches the next ordinary closer prompt', async t => {
  const root = scratch(t);
  const { state, deps, endCurrent, identity } = harness(root, 'validation-failed');
  const prompts = [];
  deps.writeFileImpl = (_dir, _path, prompt) => prompts.push(prompt);
  const run = at => maybeDispatchAmaCloser({ ...dispatchArgs(root, minutes(at)), ...deps });
  assert.equal((await run(0)).dispatched, true);
  endCurrent('validation-failed', 'nonzero_exit');
  recordHammerEarlyFailure('validation-failed', { env: { HAM_HQ_ROOT: join(root, 'hq'), HAM_REPO: REPO,
    HAM_PR_NUMBER: String(PR), HAM_TARGET_REMEDIATION_SHA: HEAD, HQ_LAUNCH_REQUEST_ID: state.ended },
  validationFailure: { testNames: ['rejects stale handoff'], outputTail: 'expected refusal, received success' } });
  assert.equal((await run(1)).dispatched, false);
  assert.equal((await run(7)).dispatched, true);
  assert.equal(state.launches, 2);
  assert.match(prompts[1], /Prior local validation failure/);
  assert.match(prompts[1], /rejects stale handoff/);
  assert.match(prompts[1], /expected refusal, received success/);
  assert.match(prompts[1], new RegExp(HEAD));
  assert.equal(readHammerRetryCapLedger(root, identity).lifetimeAttemptCount, 2);
});
