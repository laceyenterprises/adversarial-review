import { ensureReviewStateSchema, openReviewStateDb } from '../src/review-state.mjs';
import { observeClosureLag } from '../src/ama/closure-lag.mjs';
import { readAmaAuditEntry, writeAmaAuditEntry, appendAmaAuditAttempt } from '../src/ama/audit.mjs';
import './helpers/load-aware-timeout-fixture.mjs';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { execGhWithRetry } from '../src/gh-cli.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'acorn';
import { createAgentOsHqReviewerRuntimeAdapter } from '../src/adapters/reviewer-runtime/agent-os-hq/index.mjs';
import { createCliDirectReviewerRuntimeAdapter } from '../src/adapters/reviewer-runtime/cli-direct/index.mjs';
import { acquireDaemonMergeLease, acquireMergeLease, releaseMergeLease, withDaemonMergeReservation, readMergeLeaseWaiters, readMergeLeaseAttempts, recordMergeLeaseGateAttempt } from '../src/ama/merge-lease.mjs';
import { isPreMergeBaseDecline } from '../src/ama/daemon-decline.mjs';
import { runDaemonCleanMergeAttempt } from '../src/daemon-clean-merge.mjs';
import { timePostedReviewStep } from '../src/posted-review-row.mjs';
import { requiredWorkflowGitHub } from './helpers/required-workflow-fixture.mjs';

import {
  attemptDaemonCleanMerge,
  classifyDaemonMergeError,
  execDaemonMergeCommand,
  daemonMergeBackoffMs,
  isDaemonMergeReviewAllowed,
  isFullyCleanSettledReview,
  sameFullReviewHead,
  DAEMON_MERGE_CLOSURE_AUTHORITY,
  DAEMON_MERGE_DISPOSITION,
  __testables__,
} from '../src/ama/daemon-merge.mjs';

const HEAD = 'd1c064df0f16dff999adeb51484fcd0a8a0747b6';
const OTHER_HEAD = 'aaaa1111bbbb2222cccc3333dddd4444eeee5555';

// A fully-eligible + fully-clean live gate: settled-success, two green checks,
// open MERGEABLE / non-BEHIND PR, matching heads.
function greenGate(overrides = {}) {
  return {
    candidateHead: HEAD,
    requiredChecks: [
      { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' },
      { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
    ],
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    prState: 'OPEN',
    merged: false,
    labels: [],
    branchProtectionRequiredContexts: ['agent-os/adversarial-gate'],
    ...overrides,
  };
}

function cleanReview(overrides = {}) {
  return {
    headSha: HEAD,
    blockingFindingCount: 0,
    blockingFindingState: 'known',
    nonBlockingFindingCount: 0,
    nonBlockingFindingState: 'known',
    ...overrides,
  };
}

test('fleet stop at the merge boundary releases the lease without permanent parking', async () => {
  for (const reason of ['fleet-stop-active', 'fleet-stop-merge-kill', 'fleet-stop-unreadable']) {
    const harness = makeHarness({ mergeResults: [{ exitCode: 1, stderr: reason,
      closureHold: { reason, needsOperator: false } }] });
    const stopped = await attemptDaemonCleanMerge(baseArgs(harness));
    assert.equal(stopped.reason, reason);
    assert.equal(stopped.permanent, false);
    assert.equal(stopped.manualCloseRequired, false);
    assert.equal(harness.calls.release, 1);
    assert.equal(harness.calls.sleeps.length, 0);
    assert.equal(harness.calls.auditAppends.at(-1).attempt.outcome, 'deferred');
    harness.deps.runMergeImpl = async () => ({ exitCode: 0 });
    const resumed = await attemptDaemonCleanMerge(baseArgs(harness));
    assert.equal(resumed.merged, true);
  }
});

// Build a harness with recording, dependency-injected collaborators. `merge`
// pops from a queued list of results so we can script transient-then-success.
function makeHarness({
  mergeResults = [{ exitCode: 0, stdout: '', stderr: '' }],
  liveGate = greenGate(),
  liveGateSequence = null,
  leaseAcquired = true,
  existingLease = null,
  priorAudit = null,
} = {}) {
  const calls = {
    fetchLiveGate: 0,
    merge: 0,
    localCi: 0, // MUST stay 0 — the daemon never runs local CI.
    acquire: 0,
    release: 0,
    sleeps: [],
    auditAppends: [],
    auditWrites: [],
  };
  const auditStore = new Map();
  const auditKey = (repo, pr, head) => `${repo}#${pr}@${head}`;
  if (priorAudit) auditStore.set(auditKey(priorAudit.repo, priorAudit.prNumber, priorAudit.headSha), priorAudit.doc);

  const lease = { leaseId: 'lease-1', repo: 'o/r', base: 'main', holderPr: 7, holderHead: HEAD };

  const harness = {
    calls,
    auditStore,
    deps: {
      fetchLiveGateImpl: async () => {
        const idx = calls.fetchLiveGate;
        calls.fetchLiveGate += 1;
        if (Array.isArray(liveGateSequence)) {
          const next = liveGateSequence[Math.min(idx, liveGateSequence.length - 1)];
          if (next instanceof Error) throw next;
          if (typeof next === 'function') return next();
          return next;
        }
        return liveGate;
      },
      acquireLeaseImpl: async () => {
        calls.acquire += 1;
        if (!leaseAcquired) return { acquired: false, existingLease };
        return { acquired: true, lease };
      },
      releaseLeaseImpl: (l, outcome) => {
        harness.releaseOutcome = outcome;
        calls.release += 1;
        harness.releasedLease = l;
      },
      runMergeImpl: async (ctx) => {
        calls.merge += 1;
        harness.lastMergeCtx = ctx;
        const res = mergeResults[Math.min(calls.merge - 1, mergeResults.length - 1)];
        if (res instanceof Error) throw res;
        return res;
      },
      writeAuditImpl: ({ repo, prNumber, headSha, attempt, metadata }) => {
        calls.auditWrites.push({ repo, prNumber, headSha, attempt, metadata });
        const doc = auditStore.get(auditKey(repo, prNumber, headSha)) || {
          repo,
          prNumber,
          headSha,
          ...metadata,
          attempts: [],
        };
        doc.attempts = [...(doc.attempts || []), attempt];
        doc.status = attempt.outcome;
        Object.assign(doc, metadata);
        auditStore.set(auditKey(repo, prNumber, headSha), doc);
        return { filePath: auditKey(repo, prNumber, headSha), doc };
      },
      appendAuditImpl: ({ repo, prNumber, headSha, attempt }) => {
        calls.auditAppends.push({ repo, prNumber, headSha, attempt });
        const key = auditKey(repo, prNumber, headSha);
        const doc = auditStore.get(key) || { repo, prNumber, headSha, attempts: [] };
        doc.attempts = [...(doc.attempts || []), attempt];
        doc.status = attempt.outcome;
        auditStore.set(key, doc);
        return { filePath: key, doc };
      },
      readAuditImpl: (_hqRoot, repo, prNumber, headSha) =>
        auditStore.get(auditKey(repo, prNumber, headSha)) || null,
      sleep: async (ms) => {
        calls.sleeps.push(ms);
      },
      rng: () => 0, // deterministic: no jitter.
      logger: { log() {}, warn() {} },
    },
  };
  return harness;
}

function baseArgs(harness, overrides = {}) {
  return {
    repo: 'o/r',
    prNumber: 7,
    prTitle: 'Preserve author title',
    base: 'main',
    validatedHead: HEAD,
    verdict: 'settled-success',
    reviewState: cleanReview(),
    liveGate: greenGate(),
    branchProtectionRequired: true,
    requiredGateContext: 'agent-os/adversarial-gate',
    branchProtectionRequiredContexts: ['agent-os/adversarial-gate'],
    mergeMethod: 'squash',
    hqRoot: '/hq',
    auditMetadata: { reviewer: 'codex', riskClass: 'low' },
    ...harness.deps,
    ...overrides,
  };
}

test('daemon starts a missing required workflow under the lease and waits for green on the same head', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'daemon-required-workflow-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const gh = requiredWorkflowGitHub({ repo: 'o/r', head: HEAD });
  const pending = { action: 'wait-for-CI', reason: 'checks-pending' };
  const leakScan = { name: 'leak-scan', conclusion: 'SUCCESS' };
  const unit = conclusion => ({ name: 'unit-tests', status: 'COMPLETED', conclusion });
  const attempt = async ({ head = HEAD, checks = [leakScan], liveHead = head, nextAction = pending, canStartMissingWorkflowsImpl } = {}) => {
    const liveGate = greenGate({ candidateHead: head, requiredChecks: checks });
    const h = makeHarness({ liveGate: { ...liveGate, candidateHead: liveHead } });
    const lease = { leaseId: 'leased', repo: 'o/r', base: 'main', holderPr: 7, holderHead: head };
    let held = false;
    const acquire = t.mock.fn(() => { held = true; return { acquired: true, lease }; });
    const result = await attemptDaemonCleanMerge(baseArgs(h, { rootDir, hqRoot: rootDir, liveGate,
      validatedHead: head, reviewState: cleanReview({ headSha: head }), requiredCheckContexts: ['unit-tests'],
      getNextAction: () => nextAction, execFileImpl: gh.execFileImpl, canStartMissingWorkflowsImpl,
      acquireLeaseImpl: acquire,
      inspectMergeLeaseImpl: () => ({ lease: held ? lease : null, holderLiveness: 'live', pastDeadline: false }),
      releaseLeaseImpl: () => { held = false; },
    }));
    return { result, merges: h.calls.merge, acquisitions: acquire.mock.callCount(), liveReads: h.calls.fetchLiveGate };
  };
  const held = await attempt({ canStartMissingWorkflowsImpl: async () => false });
  assert.equal(held.result.reason, 'pending-required-checks');
  assert.equal(held.result.recoveryWait, true);
  assert.equal(held.acquisitions, 0);
  assert.equal(held.liveReads, 0);
  assert.deepEqual(gh.posts, []);
  assert.equal((await attempt()).result.reason, 'pending-required-checks');
  assert.deepEqual(gh.posts, [HEAD]);
  const reserved = await attempt();
  assert.equal(reserved.merges, 0);
  assert.equal(reserved.acquisitions, 0, 'a reserved context must not reacquire the merge lease');
  assert.equal(reserved.liveReads, 0, 'a reserved context must not read the in-lease gate');
  assert.equal((await attempt({ checks: [leakScan, unit('FAILURE')] })).merges, 0);
  assert.equal((await attempt({ checks: [leakScan, unit('SUCCESS')], nextAction: null, liveHead: OTHER_HEAD })).merges, 0);
  assert.deepEqual(gh.posts, [HEAD]);
  gh.head = OTHER_HEAD;
  gh.fork = true;
  assert.equal((await attempt({ head: OTHER_HEAD })).merges, 0);
  assert.deepEqual(gh.posts, [HEAD]);
  gh.fork = false;
  assert.equal((await attempt({ head: OTHER_HEAD })).result.reason, 'pending-required-checks');
  assert.deepEqual(gh.posts, [HEAD, OTHER_HEAD]);
  assert.equal((await attempt({ head: OTHER_HEAD, checks: [leakScan, unit('SUCCESS')], nextAction: null })).merges, 1);
  assert.deepEqual(gh.posts, [HEAD, OTHER_HEAD]);
});

test('a raced hammer hold charges one daemon release and later passes avoid lease, gate, audit and page work', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'daemon-writer-hold-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const h = makeHarness();
  const lane = { rootDir, repo: 'o/r', base: 'main', holderPid: process.pid, holderHost: hostname() };
  let now = '2026-11-24T00:00:00.000Z';
  recordMergeLeaseGateAttempt({ ...lane, pr: 7, head: HEAD, now });
  const acquire = () => {
    h.calls.acquire++;
    return acquireDaemonMergeLease({ ...lane, holderPr: 7, holderHead: HEAD, now });
  };
  h.deps.releaseLeaseImpl = (lease, outcome) => {
    h.calls.release++;
    assert.equal(releaseMergeLease({ rootDir, ...lease, now, ...outcome }).released, true);
  };
  const originalBase = 'b'.repeat(40);
  h.deps.acquireLeaseImpl = async () => {
    h.auditStore.set(`o/r#7@${HEAD}`, { status: 'deferred', attempts: [{
      outcome: 'deferred', reason: 'merge-writer-deferred', attemptPhase: 'hammer-gh-pr-merge', validatedHead: HEAD,
      mergeWriter: { baseSha: originalBase, baseRef: 'main', write: 'unknown', readback: 'unavailable' },
    }] });
    h.deps.acquireLeaseImpl = acquire;
    return acquire();
  };
  let baseSha = originalBase;
  const identityReadAcquisitions = [];
  let pages = 0;
  const overrides = { rootDir, hqRoot: rootDir, now: () => now, writerHoldPageImpl: async () => { pages++; },
    readWriterIdentityImpl: async () => {
    identityReadAcquisitions.push(h.calls.acquire);
    return { prState: 'open', headSha: HEAD, baseBranch: 'main', baseSha };
  } };
  const hold = await attemptDaemonCleanMerge(baseArgs(h, overrides));
  assert.equal(hold.reason, 'merge-writer-deferred');
  assert.equal(h.calls.merge, 0);
  assert.equal(h.calls.release, 1);
  for (const minute of ['01', '02', '03']) {
    now = `2026-11-24T00:${minute}:00.000Z`;
    const repeat = await attemptDaemonCleanMerge(baseArgs(h, overrides));
    assert.equal(repeat.reason, 'merge-writer-deferred');
    assert.equal(repeat.leaseAcquired, false);
    const [retry] = readMergeLeaseAttempts(rootDir, lane);
    assert.equal(retry.attempts, 1);
    assert.equal(retry.consecutiveNoMergeReleases, 1);
    assert.equal(retry.retryable || 0, 0);
  }
  assert.equal(h.calls.release, 1);
  assert.equal(h.calls.fetchLiveGate, 0);
  assert.equal(h.calls.auditWrites.length, 0);
  assert.equal(h.calls.merge, 0);
  assert.equal(pages, 1);
  assert.deepEqual(identityReadAcquisitions, [1]);
  baseSha = 'c'.repeat(40);
  now = '2026-11-24T00:05:00.000Z';
  const changed = await attemptDaemonCleanMerge(baseArgs(h, overrides));
  assert.equal(changed.merged, true);
  assert.equal(h.calls.merge, 1);
  assert.equal(h.calls.release, 2);
  assert.deepEqual(identityReadAcquisitions, [1, 1, 2], 'one fresh final pre-click read under the lease');
});

test('HAMLATEAUDIT-01: changed terminal review proof refuses merge under the held daemon lease', async () => {
  const h = makeHarness();
  h.deps.fetchLiveGateImpl = async () => greenGate({
    terminalReviewProof: { ok: false, reason: 'review-changed-since-validation' },
  });
  const result = await attemptDaemonCleanMerge(baseArgs(h));
  assert.equal(result.merged, false);
  assert.equal(h.calls.merge, 0);
  assert.equal(h.calls.release, 1);
  assert.equal(result.reason, 'review-changed-since-validation');
  assert.equal(result.permanent, false);
  assert.equal(result.retryAfterMs, 300_000);
  assert.equal(result.mergeNotInvoked, true);
});

test('terminal review holds refuse before lease acquisition and remain recoverable at the transport', async () => {
  for (const reason of ['operator-review-changes-requested', 'review-changed-since-validation',
    'terminal-review-evidence-unavailable']) {
    const h = makeHarness();
    const result = await attemptDaemonCleanMerge(baseArgs(h, {
      liveGate: greenGate({ terminalReviewProof: { ok: false, reason } }),
    }));
    assert.equal(result.reason, reason);
    assert.equal(result.retryAfterMs, 300_000);
    assert.equal(result.skipMergeAgent, true);
    assert.equal(h.calls.acquire, 0);
    assert.equal(h.calls.merge, 0);
    assert.equal(h.calls.auditWrites.length, 0);
    const racing = makeHarness({ mergeResults: [{ exitCode: 1, mergeNotInvoked: true,
      closureHold: { ok: false, reason } }] });
    const held = await attemptDaemonCleanMerge(baseArgs(racing));
    assert.equal(held.permanent, false);
    assert.equal(held.retryAfterMs, 300_000);
    assert.equal(held.mergeNotInvoked, true);
  }
});

test('a base transport hold proves no merge invocation only on the first merge-loop attempt', async () => {
  const baseHold = {
    exitCode: 1,
    mergeNotInvoked: true,
    closureHold: { reason: 'stacked-base-read-failed', needsOperator: false },
  };
  // The wrapper uses this hold for a base-route deferral before the subprocess.
  const retryableFailure = { exitCode: 1, stderr: 'connection reset by peer' };
  for (const firstAttempt of [true, false]) {
    const mergeResults = firstAttempt ? [baseHold] : [retryableFailure, baseHold];
    const h = makeHarness({ mergeResults });
    const result = await attemptDaemonCleanMerge(baseArgs(h));
    assert.equal(result.reason, baseHold.closureHold.reason);
    assert.equal(result.merged, false);
    assert.equal(result.mergeNotInvoked, firstAttempt ? true : undefined);
    assert.equal(h.calls.merge, mergeResults.length);
    assert.equal(h.calls.release, 1);
  }
});

test('the daemon reads the live base and reaches merge transport with a null signal', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'daemon-base-currency-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const h = makeHarness();
  const calls = [];
  const result = await runDaemonCleanMergeAttempt({
    rootDir, cfg: {}, repoPath: 'o/r', prNumber: 7, currentPrHeadSha: HEAD, signal: null,
    env: { GH_TOKEN: 'synthetic-fixture-token', GHO_API_CALL_LOG_DISABLE: '1' },
    candidate: { baseBranch: 'main', headSha: HEAD },
    docsFastPath: { baseBranch: 'main', headSha: HEAD },
    fetchRollupImpl: async () => ({ state: 'OPEN', headRefOid: HEAD, baseRefName: 'main' }),
    guardStackedBaseImpl: async () => null,
    execGhWithRetryImpl: ({ execFileImpl, args }) => execFileImpl('gh', args, {}),
    execFileImpl: async (command, args, options) => {
      assert.equal(command, 'gh');
      if ('signal' in options && !(options.signal instanceof AbortSignal)) {
        throw new TypeError('Expected an AbortSignal in child-process options');
      }
      calls.push(args.slice(0, 2));
      if (args[0] === 'api') {
        return { stdout: JSON.stringify({ number: 7, repository: 'o/r', state: 'open',
          merged_at: null, headSha: HEAD, baseBranch: 'main' }), stderr: '' };
      }
      return { stdout: '', stderr: '' };
    },
    attemptDaemonCleanMergeImpl: ({ runMergeImpl }) =>
      attemptDaemonCleanMerge(baseArgs(h, { runMergeImpl })),
  });
  assert.equal(result.merged, true, result.reason);
  assert.deepEqual(calls, [['api', 'repos/o/r/pulls/7'], ['pr', 'merge']]);
});

test('execGhWithRetry preserves Node timeout metadata for a silent subprocess', async () => {
  await assert.rejects(execGhWithRetry({
    args: ['pr', 'merge', '7', '--match-head-commit', HEAD], env: {}, retries: 0, timeoutMs: 50,
    execFileImpl: (_file, _args, options) => promisify(execFile)(process.execPath,
      ['-e', 'setInterval(() => {}, 1000)'], options),
  }), error => {
    assert.deepEqual([error.killed, error.signal, error.code, error.stderr], [true, 'SIGTERM', null, '']);
    return true;
  });
});

for (const [remoteMerged, abort] of [[true, false], [false, false], [true, true], [false, true]]) {
  test(`watcher merge timeout rechecks live state (merged=${remoteMerged}, abort=${abort})`, async t => {
    const rootDir = mkdtempSync(join(tmpdir(), 'daemon-merge-timeout-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const h = makeHarness();
    const calls = [];
    let mergeCalls = 0;
    const result = await runDaemonCleanMergeAttempt({
      rootDir, cfg: {}, repoPath: 'o/r', prNumber: 7, currentPrHeadSha: HEAD,
      env: {}, candidate: { baseBranch: 'main', headSha: HEAD },
      docsFastPath: { baseBranch: 'main', headSha: HEAD },
      fetchRollupImpl: async () => ({ state: 'OPEN', headRefOid: HEAD, baseRefName: 'main' }),
      readLivePullRequestIdentityImpl: async () => ({ headSha: HEAD, baseBranch: 'main' }),
      guardStackedBaseImpl: async () => null,
      execGhWithRetryImpl: options => execGhWithRetry({ ...options, env: {}, sleep: async () => {} }),
      execFileImpl: async (_file, args) => {
        calls.push('merge');
        if (++mergeCalls > 1) assert.equal(calls.at(-2), 'live-open');
        if (abort && mergeCalls > 1) return { stdout: '', stderr: '' };
        if (abort) throw Object.assign(new Error('The operation was aborted'), {
          name: 'AbortError', killed: true, signal: 'SIGTERM',
        });
        const message = `Command failed: gh ${args.join(' ')}\n`;
        throw Object.assign(new Error(message), { killed: true, signal: 'SIGTERM', code: null, stderr: '', stdout: '' });
      },
      attemptDaemonCleanMergeImpl: ({ runMergeImpl }) => attemptDaemonCleanMerge(baseArgs(h, {
        runMergeImpl,
        fetchLiveGateImpl: async () => {
          const merged = remoteMerged && mergeCalls > 0;
          calls.push(merged ? 'live-merged' : 'live-open');
          return greenGate({ merged, prState: merged ? 'MERGED' : 'OPEN' });
        },
      })),
    });
    assert.equal(result.merged, remoteMerged || abort);
    assert.deepEqual(calls.slice(0, 3), ['live-open', 'merge', remoteMerged ? 'live-merged' : 'live-open']);
    assert.equal(mergeCalls, remoteMerged ? 1 : 2);
    if (!remoteMerged && !abort) {
      assert.equal(result.reason, 'merge-retry-budget-exhausted');
      assert.deepEqual(h.auditStore.get(`o/r#7@${HEAD}`).attempts.at(-1).mergeDiagnostics,
        { exitCode: null, signal: 'SIGTERM', stderr: '', stdout: '' });
    }
  });
}

test('a retarget after a retryable merge failure returns a base deferral without no-invocation proof', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'daemon-retry-retarget-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const h = makeHarness();
  let identityReads = 0;
  let mergeCalls = 0;
  const result = await runDaemonCleanMergeAttempt({
    rootDir, cfg: {}, repoPath: 'o/r', prNumber: 7, currentPrHeadSha: HEAD, laneWaitMs: 10_000,
    candidate: { baseBranch: 'main', headSha: HEAD },
    docsFastPath: { baseBranch: 'main', headSha: HEAD },
    fetchRollupImpl: async () => ({ state: 'OPEN', headRefOid: HEAD, baseRefName: 'main' }),
    guardStackedBaseImpl: async () => null,
    readLivePullRequestIdentityImpl: async () => ({
      headSha: HEAD, baseBranch: ++identityReads === 1 ? 'main' : 'release',
    }),
    execGhWithRetryImpl: ({ execFileImpl, args }) => execFileImpl('gh', args, {}),
    execFileImpl: async (_file, args) => {
      assert.deepEqual(args.slice(0, 2), ['pr', 'merge']);
      mergeCalls += 1;
      throw new Error('connection reset by peer');
    },
    attemptDaemonCleanMergeImpl: ({ runMergeImpl }) =>
      attemptDaemonCleanMerge(baseArgs(h, { runMergeImpl })),
  });
  assert.equal(identityReads, 2);
  assert.equal(mergeCalls, 1);
  assert.equal(result.reason, 'pr-base-moved');
  assert.equal(result.liveBase, 'release');
  assert.equal(Object.hasOwn(result, 'mergeNotInvoked'), false);
  assert.equal(isPreMergeBaseDecline(result), false);
});

test('permanent issuer gaps surface operator custody before lease, at live gate and at transport', async () => {
  const proof = { ok: false, reason: 'terminal-review-issuer-unverifiable', needsOperator: true };
  for (const stage of ['pre-lease', 'live', 'transport']) {
    const h = makeHarness({ mergeResults: [{ exitCode: 1, mergeNotInvoked: true, closureHold: proof }] });
    if (stage === 'live') h.deps.fetchLiveGateImpl = async () => greenGate({ terminalReviewProof: proof });
    const result = await attemptDaemonCleanMerge(baseArgs(h, stage === 'pre-lease'
      ? { liveGate: greenGate({ terminalReviewProof: proof }) } : {}));
    assert.equal(result.reason, proof.reason, stage);
    assert.equal(result.merged, false);
    assert.equal(result.needsOperator, true);
    assert.equal(result.recoveryWait, false);
    assert.equal(result.retryAfterMs, undefined);
    assert.equal(h.calls.merge, stage === 'transport' ? 1 : 0);
    if (stage === 'pre-lease') assert.equal(h.calls.acquire, 0);
  }
});

test('pre-merge recording follows live validation on every transport retry', async () => {
  for (const revoked of [false, true]) {
    const events = [];
    const h = makeHarness({ mergeResults: [
      { exitCode: 1, stderr: 'HTTP 503 Service Unavailable' }, { exitCode: 0 },
    ] });
    const fetchGate = h.deps.fetchLiveGateImpl;
    const merge = h.deps.runMergeImpl;
    h.deps.fetchLiveGateImpl = async () => {
      events.push('gate');
      return revoked && h.calls.merge > 0 ? greenGate({ requiredChecks: [] }) : fetchGate();
    };
    h.deps.runMergeImpl = async args => { events.push('merge'); return merge(args); };
    const result = await attemptDaemonCleanMerge(baseArgs(h, {
      beforeMergeImpl: async ({ liveGate }) => {
        assert.equal(liveGate.candidateHead, HEAD);
        assert.ok(liveGate.requiredChecks.length > 0);
        events.push('record');
      },
    }));
    assert.equal(result.merged, !revoked);
    assert.deepEqual(events, revoked
      ? ['gate', 'record', 'merge', 'gate']
      : ['gate', 'record', 'merge', 'gate', 'record', 'merge', 'gate']);
    assert.equal(h.calls.release, 1);
  }
});

test('docs range metadata write failure releases the lease without attesting or merging', async () => {
  const docsFastPath = { headSha: HEAD, baseSha: OTHER_HEAD, baseBranch: 'main' };
  const gate = greenGate({ docsFastPath });
  const h = makeHarness({ liveGate: gate });
  const write = h.deps.writeAuditImpl;
  let writes = 0, recorded = 0;
  const result = await attemptDaemonCleanMerge(baseArgs(h, {
    docsFastPath, verdict: 'docs-fast-path', reviewState: null, liveGate: gate,
    auditMetadata: { closureAuthority: 'docs-fast-path', docsFastPath },
    writeAuditImpl: args => {
      if (++writes === 2) throw new Error('synthetic metadata write failure');
      return write(args);
    },
    beforeMergeImpl: async () => { recorded++; },
  }));
  assert.equal(result.reason, 'audit-init-failed');
  assert.equal(result.disposition, 'deferred');
  assert.equal(recorded, 0);
  assert.equal(h.calls.merge, 0);
  assert.equal(h.calls.release, 1);
});

// ── Unit helpers ─────────────────────────────────────────────────────────────

test('isFullyCleanSettledReview: zero/known both → clean', () => {
  assert.equal(isFullyCleanSettledReview(cleanReview()), true);
});

test('isFullyCleanSettledReview: any finding or unknown state → not clean', () => {
  assert.equal(isFullyCleanSettledReview(cleanReview({ blockingFindingCount: 1 })), false);
  assert.equal(isFullyCleanSettledReview(cleanReview({ nonBlockingFindingCount: 2 })), false);
  assert.equal(isFullyCleanSettledReview(cleanReview({ blockingFindingState: 'unknown' })), false);
  assert.equal(isFullyCleanSettledReview(cleanReview({ nonBlockingFindingState: 'unknown' })), false);
});

test('isDaemonMergeReviewAllowed: strict mode controls non-blocking daemon shortcut only', () => {
  assert.equal(isDaemonMergeReviewAllowed(cleanReview(), { strictNonBlockingRemediation: true }), true);
  assert.equal(
    isDaemonMergeReviewAllowed(cleanReview({ nonBlockingFindingCount: 1 }), { strictNonBlockingRemediation: true }),
    false,
  );
  assert.equal(
    isDaemonMergeReviewAllowed(cleanReview({ nonBlockingFindingCount: 1 }), { strictNonBlockingRemediation: false }),
    true,
  );
  assert.equal(
    isDaemonMergeReviewAllowed(cleanReview({ blockingFindingCount: 1 }), { strictNonBlockingRemediation: false }),
    false,
  );
  assert.equal(
    isDaemonMergeReviewAllowed(cleanReview({ nonBlockingFindingState: 'unknown' }), { strictNonBlockingRemediation: false }),
    false,
  );
});

test('isFullyCleanSettledReview: known state still rejects missing or boolean counts', () => {
  assert.equal(isFullyCleanSettledReview(cleanReview({ blockingFindingCount: null })), false);
  assert.equal(isFullyCleanSettledReview(cleanReview({ nonBlockingFindingCount: '' })), false);
  assert.equal(isFullyCleanSettledReview(cleanReview({ blockingFindingCount: false })), false);
  assert.equal(__testables__.uncleanReason(cleanReview({ blockingFindingCount: null })), 'findings-unknown');
  assert.equal(__testables__.normalizeFindingCount('0'), 0);
});

test('a command echo cannot classify a merge failure or mask a real refusal', async () => {
  const message = `Command failed: gh pr merge 7 --match-head-commit ${HEAD} --body already merged, draft\n`;
  assert.equal(classifyDaemonMergeError(message), 'unclassified');
  assert.equal(classifyDaemonMergeError({ stdout: message }), 'unclassified');
  assert.equal(classifyDaemonMergeError({ message, killed: true, signal: 'SIGTERM' }), 'retryable');
  assert.equal(classifyDaemonMergeError(Object.assign(new Error('unexpected interruption diagnostic'),
    { signal: 'SIGTERM' })), 'unclassified');
  for (const stderr of ['permission denied', 'branch protection rules not satisfied', 'merge conflict', 'head changed']) {
    assert.equal(classifyDaemonMergeError({ message, signal: 'SIGTERM', stderr }), 'permanent');
  }
  const file = '/path with spaces/bin/gh';
  const args = ['pr', 'merge', '7', '--body', 'subject\nalready merged'];
  const original = Object.assign(
    new Error(`Command failed: ${file} ${args.join(' ')}\nbranch protection rules not satisfied`),
    { code: 1 },
  );
  await assert.rejects(execDaemonMergeCommand(async () => { throw original; }, file, args), error => {
    assert.notEqual(error, original);
    assert.equal(error.message, 'branch protection rules not satisfied');
    assert.equal(error.code, 1);
    assert.equal(classifyDaemonMergeError(error), 'permanent');
    return true;
  });
  assert.match(original.message, /^Command failed:/);
});

test('classifyDaemonMergeError mirrors the hammer classifier order', () => {
  assert.equal(classifyDaemonMergeError('This pull request was already merged'), 'already-merged');
  assert.equal(classifyDaemonMergeError('Head branch does not match match-head-commit'), 'permanent');
  assert.equal(classifyDaemonMergeError('branch protection rules not satisfied'), 'permanent');
  assert.equal(classifyDaemonMergeError('required check has not succeeded'), 'permanent');
  assert.equal(classifyDaemonMergeError('HTTP 403 forbidden'), 'permanent');
  for (const kind of ['primary', 'secondary', 'deferred']) {
    assert.equal(classifyDaemonMergeError(`HTTP 403 forbidden\ngithub-rate-limit: ${kind}\n`), 'retryable');
    assert.equal(classifyDaemonMergeError({ stderr: `HTTP 403 forbidden\ngithub-rate-limit: ${kind}\n` }), 'retryable');
  }
  assert.equal(classifyDaemonMergeError('HTTP 403 forbidden\ngithub-rate-limit: unknown\n'), 'permanent');
  assert.equal(classifyDaemonMergeError({ stderr: 'gh: HTTP 403: API rate limit exceeded (https://api.github.com/graphql)' }), 'retryable');
  assert.equal(classifyDaemonMergeError({ stdout: 'github-rate-limit: secondary' }), 'unclassified');
  assert.equal(classifyDaemonMergeError({ stderr: '* Request at fixture\n< HTTP/2 200\n\ngithub-rate-limit: secondary\n* Request took 1ms' }), 'unclassified');
  assert.equal(classifyDaemonMergeError('connection reset by peer'), 'retryable');
  assert.equal(classifyDaemonMergeError('connection closed by peer'), 'retryable');
  assert.equal(classifyDaemonMergeError('HTTP 503 service unavailable'), 'retryable');
  assert.equal(classifyDaemonMergeError('HTTP 403 Rate Limit Exceeded'), 'permanent');
  assert.equal(classifyDaemonMergeError('secondary rate limit; Retry-After: 30'), 'unclassified');
  assert.equal(classifyDaemonMergeError({ status: 429 }), 'retryable');
  assert.equal(classifyDaemonMergeError('pull request was closed'), 'permanent');
  assert.equal(classifyDaemonMergeError('spawn gh EIO'), 'retryable');
  assert.equal(classifyDaemonMergeError('Input/output error'), 'retryable');
  assert.equal(classifyDaemonMergeError('spawn gh EAGAIN'), 'retryable');
  assert.equal(classifyDaemonMergeError('resource temporarily unavailable'), 'retryable');
  assert.equal(classifyDaemonMergeError('some brand new error text'), 'unclassified');
});

test('normalizeGateState uppercases PR state', () => {
  assert.equal(__testables__.normalizeGateState({ prState: ' open ' }).prState, 'OPEN');
  assert.equal(__testables__.normalizeGateState({ state: 'closed' }).prState, 'CLOSED');
});

test('daemonMergeBackoffMs: exponential base with deterministic jitter', () => {
  assert.equal(daemonMergeBackoffMs(1, { baseMs: 2000, rng: () => 0 }), 2000);
  assert.equal(daemonMergeBackoffMs(2, { baseMs: 2000, rng: () => 0 }), 4000);
  assert.equal(daemonMergeBackoffMs(3, { baseMs: 2000, rng: () => 0 }), 8000);
  // jitter step: floor(0.9*3)=2 → +2000ms
  assert.equal(daemonMergeBackoffMs(1, { baseMs: 2000, rng: () => 0.9 }), 4000);
});

// ── Mandatory scenario 1: fully-clean + eligible → daemon merges, no agent ───

test('clean + eligible → daemon merges inline; daemon-merge audit; no local CI, no agent spawn', async () => {
  const h = makeHarness({ mergeResults: [{ exitCode: 0 }] });
  const result = await attemptDaemonCleanMerge(baseArgs(h));

  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
  assert.equal(result.merged, true);
  assert.equal(result.attempts, 1);
  assert.equal(h.calls.merge, 1);
  assert.equal(h.calls.localCi, 0, 'daemon must NEVER run local CI');
  assert.equal(h.calls.release, 1, 'lease released');

  // A daemon-merge audit was written (init in_progress + terminal succeeded).
  const doc = h.auditStore.get('o/r#7@' + HEAD);
  assert.equal(doc.closureAuthority, DAEMON_MERGE_CLOSURE_AUTHORITY);
  assert.equal(doc.status, 'succeeded');
  const terminal = doc.attempts[doc.attempts.length - 1];
  assert.equal(terminal.outcome, 'succeeded');
  assert.equal(terminal.path, DAEMON_MERGE_CLOSURE_AUTHORITY);
  assert.deepEqual(terminal.flagState, {
    autonomousMergeExecutionEnabled: true,
    strictMode: true,
  });
  assert.deepEqual(terminal.eligibilityReasons, []);

  // The merge used --match-head-commit semantics on the validated head.
  assert.equal(h.lastMergeCtx.head, HEAD);
  assert.equal(h.lastMergeCtx.mergeMethod, 'squash');
});

test('current-head operator approval merges an older request-changes verdict with findings only outside strict mode', async () => {
  const approval = {
    applied: true, observedRevisionRef: HEAD, actor: 'operator',
    eventId: 'label-1', observedAt: '2026-09-26T19:03:00Z',
  };
  const gate = greenGate({ labels: ['operator-approved'] });
  const h = makeHarness({ liveGate: gate });
  const result = await attemptDaemonCleanMerge(baseArgs(h, {
    verdict: 'request-changes', liveGate: gate, strictMode: false,
    operatorApprovedEvidence: approval, operatorLogins: ['operator'],
    operatorLabelActorEnforcement: 'enforce',
    reviewState: cleanReview({ blockingFindingCount: 1 }),
  }));
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
  assert.equal(h.lastMergeCtx.head, HEAD);
  const strictGate = { ...gate, strictNonBlockingRemediation: true };
  const strict = makeHarness({ liveGate: strictGate });
  const strictResult = await attemptDaemonCleanMerge(baseArgs(strict, {
    verdict: 'request-changes', liveGate: strictGate, strictMode: true,
    operatorApprovedEvidence: approval, operatorLogins: ['operator'],
    operatorLabelActorEnforcement: 'enforce',
    reviewState: cleanReview({ headSha: OTHER_HEAD, nonBlockingFindingCount: 1 }),
  }));
  assert.equal(strictResult.reason, 'non-blocking-findings-present');
  assert.equal(strict.calls.acquire, 0);
  const stale = makeHarness({ liveGate: gate });
  const staleResult = await attemptDaemonCleanMerge(baseArgs(stale, {
    verdict: 'request-changes', liveGate: gate,
    operatorApprovedEvidence: { ...approval, observedRevisionRef: OTHER_HEAD },
    operatorLogins: ['operator'], operatorLabelActorEnforcement: 'enforce',
  }));
  assert.equal(staleResult.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
  assert.equal(stale.calls.merge, 0);
});

test('a missing reviewed head cannot inherit the validated head', async () => {
  const h = makeHarness();
  const result = await attemptDaemonCleanMerge(baseArgs(h, {
    reviewState: cleanReview({ headSha: null }),
  }));
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
  assert.equal(h.calls.acquire, 0);
  assert.equal(h.calls.merge, 0);
});

test('operator approval removed inside the lease holds the override without a merge', async () => {
  const approval = {
    applied: true, observedRevisionRef: HEAD, actor: 'operator',
    eventId: 'label-1', observedAt: '2026-09-26T19:03:00Z',
  };
  const h = makeHarness({ liveGate: greenGate({ labels: [] }) });
  const result = await attemptDaemonCleanMerge(baseArgs(h, {
    verdict: 'request-changes',
    strictMode: false,
    reviewState: cleanReview({ blockingFindingCount: 1 }),
    liveGate: greenGate({ labels: ['operator-approved'] }),
    operatorApprovedEvidence: approval,
    operatorLogins: ['operator'],
    operatorLabelActorEnforcement: 'enforce',
  }));
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.FAILED_CLOSED);
  assert.equal(result.reason, 'operator-approval-no-longer-current');
  assert.equal(h.calls.merge, 0);
  assert.equal(h.calls.release, 1);
  assert.equal(h.auditStore.get('o/r#7@' + HEAD).attempts.at(-1).reason,
    'operator-approval-no-longer-current');

  const clean = makeHarness({ liveGate: greenGate({ labels: [] }) });
  const cleanResult = await attemptDaemonCleanMerge(baseArgs(clean, {
    liveGate: greenGate({ labels: ['operator-approved'] }),
    operatorApprovedEvidence: approval,
    operatorLogins: ['operator'],
    operatorLabelActorEnforcement: 'enforce',
  }));
  assert.equal(cleanResult.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
  assert.equal(clean.calls.merge, 1, 'a redundant approval cannot hold a clean review');

  const accountable = makeHarness({ liveGate: greenGate({ labels: [] }) });
  const accountableResult = await attemptDaemonCleanMerge(baseArgs(accountable, {
    liveGate: greenGate({ labels: ['operator-approved'] }),
    operatorApprovedEvidence: approval,
    operatorLogins: ['operator'],
    operatorLabelActorEnforcement: 'enforce',
    auditMetadata: { closureAuthority: 'daemon-operator-approved-override' },
  }));
  assert.equal(accountableResult.reason, 'operator-approval-no-longer-current');
  assert.equal(accountable.calls.merge, 0, 'operator-accountable merge needs a live label');
});

test('strict dispatch compares full review heads case-insensitively and rejects missing or short heads', () => {
  assert.equal(sameFullReviewHead(HEAD.toUpperCase(), HEAD), true);
  assert.equal(sameFullReviewHead(HEAD, OTHER_HEAD), false);
  assert.equal(sameFullReviewHead(undefined, undefined), false);
  assert.equal(sameFullReviewHead('', ''), false);
  assert.equal(sameFullReviewHead(HEAD.slice(0, 7), HEAD.slice(0, 7)), false);
});

test('clean older-head review cannot merge after its required approval is removed in lease', async () => {
  const approval = {
    applied: true, observedRevisionRef: HEAD, actor: 'operator',
    eventId: 'label-stale-head', observedAt: '2026-09-26T19:03:00Z',
  };
  const h = makeHarness({ liveGate: greenGate({ labels: [] }) });
  const result = await attemptDaemonCleanMerge(baseArgs(h, {
    liveGate: greenGate({ labels: ['operator-approved'] }),
    operatorApprovedEvidence: approval,
    operatorLogins: ['operator'],
    operatorLabelActorEnforcement: 'enforce',
    auditMetadata: { closureAuthority: 'daemon-operator-approved-override' },
  }));
  assert.equal(result.reason, 'operator-approval-no-longer-current');
  assert.equal(h.calls.merge, 0);
  assert.equal(h.calls.release, 1);
});

test('labels unavailable inside the lease is a transient read failure without a manual-close marker', async () => {
  const h = makeHarness({ liveGate: greenGate({ labels: undefined }) });
  const result = await attemptDaemonCleanMerge(baseArgs(h));
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.FAILED_CLOSED);
  assert.equal(result.reason, 'gate-read-failed');
  assert.deepEqual(result.reasons, ['labels-unavailable']);
  assert.equal(result.permanent, false);
  assert.equal(result.manualCloseRequired, false);
  assert.equal(h.calls.merge, 0);
});

test('UNKNOWN with unreadable labels before the lease fails fast', async () => {
  const h = makeHarness();
  const liveGate = greenGate({ mergeable: 'UNKNOWN', labels: undefined });
  const result = await attemptDaemonCleanMerge(baseArgs(h, { liveGate }));
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
  assert.deepEqual(result.reasons, ['pr-mergeability-unknown', 'labels-unavailable']);
  assert.equal(h.calls.acquire, 0);
  assert.equal(h.calls.fetchLiveGate, 0);
});

test('persistent mergeable=UNKNOWN from the pre-lease read is re-sampled, then a transient read failure — never a permanent manual-close park', async () => {
  const unknown = greenGate({ mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' });
  const h = makeHarness({ liveGate: unknown });
  const result = await attemptDaemonCleanMerge(baseArgs(h, { liveGate: unknown, retryCap: 3 }));
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.FAILED_CLOSED);
  assert.equal(result.reason, 'gate-read-failed');
  assert.deepEqual(result.reasons, ['pr-mergeability-unknown']);
  assert.equal(result.permanent, false);
  assert.equal(result.manualCloseRequired, false);
  assert.equal(h.calls.merge, 0);
  assert.equal(h.calls.fetchLiveGate, 3);
  const terminal = h.calls.auditAppends.at(-1).attempt;
  assert.equal(terminal.reason, 'gate-read-failed');
  assert.equal(terminal.permanent, false);
});

test('pre-lease mergeable=UNKNOWN that resolves to MERGEABLE inside the lease merges', async () => {
  const unknown = greenGate({ mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' });
  const h = makeHarness({
    liveGateSequence: [unknown, greenGate()],
  });
  const observations = [];
  const result = await attemptDaemonCleanMerge(baseArgs(h, { liveGate: unknown,
    onEligibleImpl: ({ headSha }) => observations.push({ headSha, acquired: h.calls.acquire, merges: h.calls.merge }) }));
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
  assert.equal(h.calls.merge, 1);
  assert.equal(h.calls.acquire, 1);
  assert.equal(h.calls.sleeps.length, 1);
  assert.deepEqual(observations, [{ headSha: HEAD, acquired: 1, merges: 0 }]);
});

test('mergeable=UNKNOWN alongside a real gate miss is re-sampled, then a NON-permanent gate-not-eligible', async () => {
  const h = makeHarness({
    liveGate: greenGate({
      mergeable: 'UNKNOWN',
      requiredChecks: [{ __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' }],
    }),
  });
  const result = await attemptDaemonCleanMerge(baseArgs(h));
  assert.equal(result.reason, 'gate-not-eligible');
  assert.equal(result.permanent, false, 'a transient read riding along never locks the head out');
  assert.equal(result.manualCloseRequired, false);
  assert.deepEqual(result.reasons, ['ci-not-green', 'pr-mergeability-unknown']);
  assert.ok(h.calls.fetchLiveGate > 1, 'the UNKNOWN is re-sampled even beside a real miss');
  assert.equal(h.calls.auditAppends.at(-1).attempt.permanent, false);
});

test('a non-permanent gate-not-eligible audit does not trip Gate 3 on the next tick', async () => {
  const h = makeHarness({
    mergeResults: [{ exitCode: 0 }],
    priorAudit: {
      repo: 'o/r',
      prNumber: 7,
      headSha: HEAD,
      doc: {
        closureAuthority: DAEMON_MERGE_CLOSURE_AUTHORITY,
        status: 'failed-without-merge',
        attempts: [{ outcome: 'failed-without-merge', reason: 'gate-not-eligible', permanent: false }],
      },
    },
  });
  const result = await attemptDaemonCleanMerge(baseArgs(h));
  assert.notEqual(result.reason, 'prior-daemon-terminal-failure');
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
});

test('builder token cannot merge in enforce mode', async () => {
  const h = makeHarness({ mergeResults: [{ exitCode: 0 }] });
  const warnings = [];
  const result = await attemptDaemonCleanMerge(baseArgs(h, {
    mergeCapabilityEnforcement: 'enforce',
    mergeCredentialClass: 'github-app-codex-agent',
    logger: { log() {}, warn: (msg) => warnings.push(String(msg)) },
  }));

  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.FAILED_CLOSED);
  assert.equal(result.reason, 'builder-token-merge-refused');
  assert.equal(result.merged, false);
  assert.equal(h.calls.merge, 0, 'builder token must be refused before gh pr merge');
  assert.equal(h.calls.release, 1, 'lease released after refusal');
  assert.match(warnings.join('\n'), /"event":"merge_capability_enforcement"/);
  assert.match(warnings.join('\n'), /"action":"deny"/);
  const terminal = h.auditStore.get('o/r#7@' + HEAD).attempts.at(-1);
  assert.equal(terminal.reason, 'builder-token-merge-refused');
  assert.equal(terminal.tokenClass, 'github-app-codex-agent');
});

test('builder token is logged in observe mode and merge still proceeds', async () => {
  const h = makeHarness({ mergeResults: [{ exitCode: 0 }] });
  const warnings = [];
  const result = await attemptDaemonCleanMerge(baseArgs(h, {
    mergeCapabilityEnforcement: 'observe',
    mergeCredentialClass: 'github-app-claude-agent',
    logger: { log() {}, warn: (msg) => warnings.push(String(msg)) },
  }));

  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
  assert.equal(h.calls.merge, 1);
  assert.match(warnings.join('\n'), /"event":"merge_capability_enforcement"/);
  assert.match(warnings.join('\n'), /"action":"would-deny"/);
});

test('merge-agent and hammer token classes remain merge-capable in enforce mode', async () => {
  for (const tokenClass of ['github-app-merge-agent', 'hammer']) {
    const h = makeHarness({ mergeResults: [{ exitCode: 0 }] });
    const result = await attemptDaemonCleanMerge(baseArgs(h, {
      mergeCapabilityEnforcement: 'enforce',
      mergeCredentialClass: tokenClass,
    }));

    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED, tokenClass);
    assert.equal(h.calls.merge, 1, tokenClass);
  }
});

test('clean + eligible dismisses stale Request changes before merge', async () => {
  const h = makeHarness({ mergeResults: [{ exitCode: 0 }] });
  const dismissals = [];
  const result = await attemptDaemonCleanMerge(baseArgs(h, {
    dismissStaleRequestChangesImpl: async (ctx) => {
      dismissals.push(ctx);
      return { attempted: 1, dismissed: [{ id: 'review-1' }] };
    },
  }));

  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
  assert.equal(h.calls.merge, 1);
  assert.equal(dismissals.length, 1);
  assert.equal(dismissals[0].head, HEAD);
});

test('dismissal failure is fail-open for daemon merge without terminal audit outcome', async () => {
  const logs = [];
  const h = makeHarness({ mergeResults: [{ exitCode: 0 }] });
  h.deps.logger = {
    log(line) { logs.push(String(line)); },
    warn(line) { logs.push(String(line)); },
  };
  const result = await attemptDaemonCleanMerge(baseArgs(h, {
    dismissStaleRequestChangesImpl: async () => {
      const err = new Error('dismiss forbidden');
      err.review = { id: 'review-rc' };
      throw err;
    },
  }));

  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
  assert.equal(h.calls.merge, 1);
  assert.ok(logs.some((line) => line.includes('"event":"ama.stale_request_changes.dismissal"') && line.includes('"ok":false')));
  assert.ok(!h.calls.auditAppends.some((entry) => entry.attempt.attemptPhase === 'pre-merge-review-dismissal'));
  const doc = h.auditStore.get('o/r#7@' + HEAD);
  assert.equal(doc.status, 'succeeded');
  assert.ok(!doc.attempts.some((attempt) => attempt.attemptPhase === 'pre-merge-review-dismissal'));
});

test('blocking findings do not trigger stale Request changes dismissal', async () => {
  const h = makeHarness();
  let dismissed = false;
  const result = await attemptDaemonCleanMerge(baseArgs(h, {
    reviewState: cleanReview({ blockingFindingCount: 1 }),
    dismissStaleRequestChangesImpl: async () => {
      dismissed = true;
      return { attempted: 1, dismissed: [] };
    },
  }));

  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
  assert.equal(result.reason, 'blocking-findings-present');
  assert.equal(dismissed, false);
  assert.equal(h.calls.merge, 0);
});

test('required branch protection missing the gate → daemon declines before lease', async () => {
  const h = makeHarness();
  const result = await attemptDaemonCleanMerge(baseArgs(h, {
    branchProtectionRequiredContexts: ['ci/test'],
    liveGate: greenGate({ branchProtectionRequiredContexts: ['ci/test'] }),
  }));

  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
  assert.equal(result.reason, 'not-eligible');
  assert.deepEqual(result.reasons, ['branch-protection-missing-gate']);
  assert.equal(h.calls.acquire, 0, 'branch-protection miss must fail before lease acquisition');
});

// ── Mandatory scenario 2: transient then success → retries, exactly one audit ─

test('transient gh pr merge failure then success → bounded retry, exactly one daemon-merge audit', async () => {
  const h = makeHarness({
    mergeResults: [
      { exitCode: 1, stderr: 'HTTP 503 service unavailable' },
      { exitCode: 0 },
    ],
  });
  const result = await attemptDaemonCleanMerge(baseArgs(h));

  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
  assert.equal(result.attempts, 2);
  assert.equal(h.calls.merge, 2);
  assert.equal(h.calls.sleeps.length, 1, 'backed off exactly once');
  assert.equal(h.calls.fetchLiveGate, 3, 're-read each attempt and verify the merge before writing a receipt');

  // Exactly ONE daemon-merge audit doc, with a single terminal succeeded entry.
  assert.equal(h.auditStore.size, 1);
  const doc = h.auditStore.get('o/r#7@' + HEAD);
  const succeeded = doc.attempts.filter((a) => a.outcome === 'succeeded');
  assert.equal(succeeded.length, 1);
});

// ── Mandatory scenario 3: permanent failure → fail closed, no retry loop ──────

test('permanent merge rejection → fail closed with no retry; lease released; reason recorded', async () => {
  const warns = [];
  const h = makeHarness({
    mergeResults: [{ exitCode: 1, stderr: 'branch protection rules not satisfied', stdout: 'merge refused' }],
  });
  const result = await attemptDaemonCleanMerge(baseArgs(h, {
    logger: { log() {}, warn: (message) => warns.push(String(message)) },
  }));

  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.FAILED_CLOSED);
  assert.equal(result.merged, false);
  assert.equal(result.reason, 'permanent-merge-rejection');
  assert.equal(result.permanent, true);
  assert.equal(h.calls.merge, 1, 'no retry for permanent failure');
  assert.equal(h.calls.sleeps.length, 0);
  assert.equal(h.calls.release, 1, 'lease released');

  const doc = h.auditStore.get('o/r#7@' + HEAD);
  assert.equal(doc.status, 'failed-without-merge');
  const terminal = doc.attempts[doc.attempts.length - 1];
  assert.equal(terminal.reason, 'permanent-merge-rejection');
  assert.equal(terminal.permanent, true);
  assert.deepEqual(terminal.mergeDiagnostics, {
    exitCode: 1,
    signal: null,
    stderr: 'branch protection rules not satisfied',
    stdout: 'merge refused',
  });
  assert.match(warns.join('\n'), /branch protection rules not satisfied/);
  assert.match(warns.join('\n'), /merge refused/);
});

test('head moves off validated head between pre-lease gate and merge loop → fail closed stale-head', async () => {
  // Pre-lease snapshot is still on the validated head (passes the gate + lease),
  // but the loop's live re-read observes the head has moved.
  const h = makeHarness({ liveGateSequence: [greenGate({ candidateHead: OTHER_HEAD })] });
  const result = await attemptDaemonCleanMerge(baseArgs(h, { liveGate: greenGate() }));

  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.FAILED_CLOSED);
  assert.equal(result.reason, 'stale-head');
  assert.equal(h.calls.merge, 0, 'never attempted merge on a moved head');
  assert.equal(h.calls.release, 1);
});

test('missing fresh candidate head is treated as transient gate-read failure', async () => {
  const h = makeHarness({ liveGateSequence: [greenGate({ candidateHead: '' })] });
  const result = await attemptDaemonCleanMerge(baseArgs(h, { retryCap: 1 }));

  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.FAILED_CLOSED);
  assert.equal(result.reason, 'gate-read-failed');
  assert.equal(result.permanent, false);
  assert.equal(result.attempts, 1);
  assert.equal(h.calls.merge, 0, 'never merges without a fresh head');
  assert.equal(h.calls.release, 1);
  const doc = h.auditStore.get('o/r#7@' + HEAD);
  const terminal = doc.attempts[doc.attempts.length - 1];
  assert.equal(terminal.reason, 'gate-read-failed');
  assert.equal(terminal.permanent, false);
});

test('unexpected exception after lease acquisition still releases lease', async () => {
  const h = makeHarness({ liveGateSequence: [greenGate()] });
  await assert.rejects(
    () => attemptDaemonCleanMerge(baseArgs(h, {
      evaluateEligibilityImpl: (state) => {
        if (state.candidateHead === HEAD && h.calls.fetchLiveGate > 0) {
          throw new TypeError('malformed live gate');
        }
        return { eligible: true, reasons: [] };
      },
    })),
    /malformed live gate/,
  );

  assert.equal(h.calls.acquire, 1);
  assert.equal(h.calls.release, 1, 'lease released by outer finally');
  assert.equal(h.calls.merge, 0);
});

test('a merge subprocess abort leaves the same head eligible for another attempt', async () => {
  const abort = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
  const h = makeHarness({ mergeResults: [abort, { exitCode: 0 }] });
  const first = await attemptDaemonCleanMerge(baseArgs(h, { retryCap: 1 }));
  const next = await attemptDaemonCleanMerge(baseArgs(h));
  assert.deepEqual(
    [classifyDaemonMergeError(abort), first.reason, first.permanent, next.disposition, next.reason],
    ['retryable', 'merge-retry-budget-exhausted', false, DAEMON_MERGE_DISPOSITION.MERGED, 'merged'],
  );
});

test('aborting the held lease during a merge yields without another click or permanent failure', async () => {
  const h = makeHarness();
  const controller = new AbortController();
  const result = await attemptDaemonCleanMerge(baseArgs(h, {
    signal: controller.signal,
    runMergeImpl: async () => {
      h.calls.merge += 1;
      controller.abort();
      throw controller.signal.reason;
    },
  }));
  assert.deepEqual([result.disposition, result.reason, result.permanent],
    [DAEMON_MERGE_DISPOSITION.DEFERRED, 'operation-aborted', false]);
  assert.equal(h.calls.merge, 1);
  assert.deepEqual(h.calls.sleeps, []);
  assert.equal(h.calls.auditAppends.length, 0);
  assert.deepEqual(h.releaseOutcome, { merged: false, terminal: false, yielded: true, reason: 'operation-aborted' });
  assert.equal((await attemptDaemonCleanMerge(baseArgs(h))).merged, true);
});

test('only an abort diagnostic releases a legacy unclassified audit bar', async () => {
  const h = makeHarness({ mergeResults: [new Error('unknown merge failure'), { exitCode: 0 }] });
  const result = await attemptDaemonCleanMerge(baseArgs(h));
  assert.deepEqual([result.reason, result.permanent], ['unclassified-merge-failure', true]);
  assert.equal((await attemptDaemonCleanMerge(baseArgs(h))).reason, 'prior-daemon-terminal-failure');

  const last = h.auditStore.get(`o/r#7@${HEAD}`).attempts.at(-1);
  last.mergeDiagnostics.exitCode = 20;
  last.mergeDiagnostics.stderr = 'This operation was aborted';
  assert.equal((await attemptDaemonCleanMerge(baseArgs(h))).merged, true);
});

test('retryable failures exhaust the bounded budget → fail closed (non-permanent), one audit', async () => {
  const h = makeHarness({
    mergeResults: [{ exitCode: 1, stderr: 'connection reset by peer' }],
    retryCap: 4,
  });
  const result = await attemptDaemonCleanMerge(baseArgs(h, { retryCap: 4 }));

  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.FAILED_CLOSED);
  assert.equal(result.reason, 'merge-retry-budget-exhausted');
  assert.equal(h.calls.merge, 4, 'attempted up to the cap');
  assert.equal(h.calls.sleeps.length, 3, 'backed off between attempts only');
  const doc = h.auditStore.get('o/r#7@' + HEAD);
  const terminal = doc.attempts[doc.attempts.length - 1];
  assert.equal(terminal.permanent, false, 'exhaustion is not a permanent terminal');
  // Fix 2: a fail-closed clean review is parked with no hammer
  // fallback — the terminal audit carries an operator-visible manual-close
  // marker so ARR-02 can page on it, and the disposition surfaces it too.
  assert.equal(terminal.manualCloseRequired, true);
  assert.equal(terminal.operatorAction, 'clean-pr-parked-manual-close-required');
  assert.equal(result.manualCloseRequired, true);
});

test('prior permanent daemon terminal failure on head → declines (routes to hammer), no lease taken', async () => {
  const h = makeHarness({
    priorAudit: {
      repo: 'o/r',
      prNumber: 7,
      headSha: HEAD,
      doc: {
        closureAuthority: DAEMON_MERGE_CLOSURE_AUTHORITY,
        status: 'failed-without-merge',
        attempts: [{ outcome: 'failed-without-merge', reason: 'permanent-merge-rejection' }],
      },
    },
  });
  const result = await attemptDaemonCleanMerge(baseArgs(h));
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
  assert.equal(result.reason, 'prior-daemon-terminal-failure');
  assert.equal(h.calls.acquire, 0, 'no lease acquisition on a permanently-failed head');
});

test('legacy command-only audit permits another attempt while a real refusal still holds', () => {
  const stderr = `Command failed: gh pr merge 7 --match-head-commit ${HEAD} --body draft...[truncated]`;
  for (const stdout of ['', 'merge conflict']) {
    assert.equal(__testables__.priorDaemonPermanentFailure({ readAuditImpl: () => ({
      status: 'failed-without-merge', closureAuthority: DAEMON_MERGE_CLOSURE_AUTHORITY,
      attempts: [{ reason: 'permanent-merge-rejection', mergeDiagnostics: { stderr, stdout } }],
    }) }), Boolean(stdout));
  }
});

test('merge diagnostics keep the tail of the real response without the command body', async () => {
  const refusal = 'branch protection rules not satisfied';
  const h = makeHarness({ mergeResults: [Object.assign(
    new Error(`Command failed: gh pr merge 7 --match-head-commit ${HEAD} --body private fixture body`),
    { code: 2, signal: null, stderr: `${'x'.repeat(4100)}\n${refusal}` },
  )] });
  const result = await attemptDaemonCleanMerge(baseArgs(h));
  assert.equal(result.reason, 'permanent-merge-rejection');
  const diagnostics = h.auditStore.get(`o/r#7@${HEAD}`).attempts.at(-1).mergeDiagnostics;
  assert.equal(diagnostics.exitCode, 2);
  assert.match(diagnostics.stderr, /^\.\.\.\[truncated\]/);
  assert.ok(diagnostics.stderr.endsWith(refusal));
  assert.doesNotMatch(JSON.stringify(diagnostics), /private fixture body/);
});

// ── Mandatory scenario 4: findings present under strict mode → routes to hammer

test('≥1 blocking finding → daemon declines (not-taken), never touches lease or merge', async () => {
  const h = makeHarness();
  const result = await attemptDaemonCleanMerge(
    baseArgs(h, { reviewState: cleanReview({ blockingFindingCount: 1 }) }),
  );
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
  assert.equal(result.reason, 'blocking-findings-present');
  assert.equal(h.calls.acquire, 0);
  assert.equal(h.calls.merge, 0);
});

test('HAM terminal remediation verdict cannot merge over a stale independent review', async () => {
  const h = makeHarness({ mergeResults: [{ exitCode: 0 }] });
  const result = await attemptDaemonCleanMerge(baseArgs(h, {
    verdict: 'ham_terminal_remediation_validated',
    reviewState: cleanReview({ headSha: OTHER_HEAD }),
  }));

  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
  assert.ok(result.reasons?.includes('stale-review-head') || result.reason === 'stale-review-head');
  assert.equal(h.calls.merge, 0);
});

for (const path of ['approval', 'terminal HAM', 'closer certification']) {
  test(`strict domain policy forbids the ${path} daemon bypass for exact-head findings`, async () => {
    const gate = greenGate({ labels: ['operator-approved'], strictNonBlockingRemediation: true });
    const h = makeHarness({ liveGate: gate });
    const bypass = path === 'approval' ? {
      operatorApprovedEvidence: { applied: true, observedRevisionRef: HEAD, actor: 'operator',
        eventId: 'label-1', observedAt: '2026-09-26T19:03:00Z' },
      operatorLogins: ['operator'],
      operatorLabelActorEnforcement: 'enforce',
    } : path === 'terminal HAM' ? {
      verdict: 'ham_terminal_remediation_validated', allowHamTerminalRemediation: true,
    } : { allowHeadCloserCertifiedNonBlocking: true };
    const result = await attemptDaemonCleanMerge(baseArgs(h, {
      ...bypass,
      flags: { autonomousMergeExecutionEnabled: true },
      liveGate: gate,
      reviewState: cleanReview({ headSha: HEAD, nonBlockingFindingCount: 1 }),
    }));
    assert.equal(result.reason, 'non-blocking-findings-present');
    assert.equal(h.calls.acquire, 0);
    assert.equal(h.calls.merge, 0);
  });
}

test('≥1 non-blocking finding → daemon declines (not-taken) under strict mode', async () => {
  const liveGate = greenGate({ strictNonBlockingRemediation: true });
  const h = makeHarness({ liveGate });
  const result = await attemptDaemonCleanMerge(
    baseArgs(h, { liveGate, reviewState: cleanReview({ nonBlockingFindingCount: 3 }) }),
  );
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
  assert.equal(result.reason, 'non-blocking-findings-present');
  assert.equal(h.calls.merge, 0);
});

test('unknown finding classification → daemon declines (fail closed to hammer)', async () => {
  const h = makeHarness();
  const result = await attemptDaemonCleanMerge(
    baseArgs(h, { reviewState: cleanReview({ blockingFindingState: 'unknown' }) }),
  );
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
  assert.equal(result.reason, 'findings-unknown');
  assert.equal(h.calls.acquire, 0);
});

// ── Mandatory scenario 5: lease contention → defers, no double-merge ──────────

test('lease held by another principal → defers cleanly; no merge, no audit', async () => {
  const h = makeHarness({ leaseAcquired: false, existingLease: { holderPr: 99 } });
  const result = await attemptDaemonCleanMerge(baseArgs(h));
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.DEFERRED);
  assert.equal(result.reason, 'lease-contended');
  assert.equal(h.calls.acquire, 3, 'contention retries within the same tick');
  assert.deepEqual(h.calls.sleeps, [250, 500]);
  assert.equal(h.calls.merge, 0, 'no double-merge under contention');
  assert.equal(h.calls.release, 0, 'never release a lease we do not hold');
  assert.equal(h.auditStore.size, 0);
});

for (const gateAfterWait of ['green', 'pending', 'behind', 'moved-head']) {
  test(`LEASEFAIR-01 durable daemon waiter resumes before closers with ${gateAfterWait} live gate`, async t => {
    const rootDir = mkdtempSync(join(tmpdir(), 'daemon-fair-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const identity = { rootDir, repo: 'o/r', base: 'main', holderPid: process.pid, holderHost: hostname() };
    const holder = acquireMergeLease({ ...identity, holderPr: 99, holderHead: 'closer-head' });
    const h = makeHarness();
    h.deps.acquireLeaseImpl = () => acquireDaemonMergeLease({ ...identity, holderPr: 7, holderHead: HEAD });
    h.deps.releaseLeaseImpl = lease => releaseMergeLease({ rootDir, ...lease });
    const deferred = await attemptDaemonCleanMerge(baseArgs(h));
    assert.equal(deferred.reason, 'lease-contended');
    assert.equal(deferred.queuePosition, 1);
    assert.equal(deferred.waitMessage, 'waiting for the merge lease, position 1');
    assert.equal(h.calls.merge, 0);
    releaseMergeLease({ rootDir, ...holder.lease });
    for (let i = 0; i < 8; i++) {
      assert.equal(acquireMergeLease({ ...identity, holderPr: 200 + i, holderHead: 'closer-head',
        waiterId: `closer-${i}`, registerWaiter: true }).acquired, false);
    }
    // Admission is still green; change only the fresh gate read under the lease.
    h.deps.fetchLiveGateImpl = async () => greenGate(gateAfterWait === 'pending'
      ? { requiredChecks: [{ name: 'test', status: 'IN_PROGRESS', conclusion: null }] }
      : gateAfterWait === 'behind' ? { mergeStateStatus: 'BEHIND' }
      : gateAfterWait === 'moved-head' ? { candidateHead: OTHER_HEAD } : {});
    const resumed = await attemptDaemonCleanMerge(baseArgs(h));
    assert.equal(resumed.leaseAcquired, true, 'next eligible poll acquires despite eight closer waiters');
    assert.equal(resumed.merged, gateAfterWait === 'green');
    assert.equal(h.calls.merge, gateAfterWait === 'green' ? 1 : 0, 'never merge stale-base, pending CI or moved head');
  });
}

// ── Mandatory scenario 6: ineligible GitHub state → no merge; reason surfaced ─

test('GitHub-red required checks → not-taken with ci-not-green; no lease, no merge', async () => {
  const h = makeHarness();
  const redGate = greenGate({
    requiredChecks: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' }],
  });
  const result = await attemptDaemonCleanMerge(baseArgs(h, { liveGate: redGate }));
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
  assert.equal(result.reason, 'not-eligible');
  assert.ok(result.reasons.includes('ci-not-green'));
  assert.equal(h.calls.acquire, 0);
  assert.equal(h.calls.merge, 0);
});

test('not mergeable (CONFLICTING) → not-taken with pr-not-mergeable', async () => {
  const h = makeHarness();
  const result = await attemptDaemonCleanMerge(
    baseArgs(h, { liveGate: greenGate({ mergeable: 'CONFLICTING' }) }),
  );
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
  assert.ok(result.reasons.includes('pr-not-mergeable'));
  assert.equal(h.calls.merge, 0);
});

test('stale head (candidate != validated) at pre-lease gate → not-taken with stale-head', async () => {
  const h = makeHarness();
  const result = await attemptDaemonCleanMerge(
    baseArgs(h, { liveGate: greenGate({ candidateHead: OTHER_HEAD }) }),
  );
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
  assert.ok(result.reasons.includes('stale-head'));
  assert.equal(h.calls.acquire, 0);
});

// ── Extra: eligibility re-check between attempts (CI goes red mid-retry) ──────

test('CI goes red on the retry re-read → fail closed gate-not-eligible; no further merge', async () => {
  const h = makeHarness({
    mergeResults: [{ exitCode: 1, stderr: 'HTTP 503 service unavailable' }, { exitCode: 0 }],
    liveGateSequence: [
      greenGate(),
      greenGate({
        requiredChecks: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' }],
      }),
    ],
  });
  const result = await attemptDaemonCleanMerge(baseArgs(h, {
    fetchLiveGateImpl: h.deps.fetchLiveGateImpl,
    mergeResults: undefined,
  }));
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.FAILED_CLOSED);
  assert.equal(result.reason, 'gate-not-eligible');
  assert.equal(h.calls.merge, 1, 'did not attempt merge after CI flipped red');
});

// ── Extra: already-merged idempotent re-entry ────────────────────────────────

test('live gate reports MERGED at validated head → treated as merged success', async () => {
  const h = makeHarness({ liveGate: greenGate({ merged: true, prState: 'MERGED' }) });
  const result = await attemptDaemonCleanMerge(
    baseArgs(h, { liveGate: greenGate({ merged: true, prState: 'MERGED' }) }),
  );
  // pre-lease eligibility fails on MERGED prState (not OPEN) → declines cleanly,
  // which is correct: an already-merged PR is not a daemon merge candidate.
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
});

test('__testables__ exposes the permanent-reason set', () => {
  assert.ok(__testables__.PERMANENT_TERMINAL_REASONS.includes('stale-head'));
  assert.ok(__testables__.PERMANENT_TERMINAL_REASONS.includes('permanent-merge-rejection'));
  assert.ok(!__testables__.PERMANENT_TERMINAL_REASONS.includes('merge-retry-budget-exhausted'));
});

test('protective predecessor: dependent with open protector is held before lease and emits finding', async () => {
  const h = makeHarness();
  const findings = [];
  const result = await attemptDaemonCleanMerge(baseArgs(h, {
    prBody: [
      'Implements wider reaping.',
      '',
      'Protects-Against-Unsafe-Merge-Until-PR: #6767',
    ].join('\n'),
    fetchProtectivePredecessorStateImpl: async ({ prNumber }) => ({
      prNumber,
      state: 'OPEN',
    }),
    emitFindingImpl: async (finding) => findings.push(finding),
  }));

  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
  assert.equal(result.reason, 'protective-predecessor-open');
  assert.equal(h.calls.acquire, 0);
  assert.equal(h.calls.merge, 0);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].dependentPrNumber, 7);
  assert.equal(findings[0].protectorPrNumber, 6767);
  assert.match(findings[0].reason, /#7/);
  assert.match(findings[0].reason, /#6767/);
});

test('protective predecessor: closed protector allows the ordinary daemon path', async () => {
  const h = makeHarness();
  const result = await attemptDaemonCleanMerge(baseArgs(h, {
    prBody: 'Protects-Against-Unsafe-Merge-Until-PR: #6767',
    fetchProtectivePredecessorStateImpl: async () => ({ state: 'MERGED' }),
  }));

  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
  assert.equal(h.calls.acquire, 1);
  assert.equal(h.calls.merge, 1);
});

test('protective predecessor: missing protector state fails closed before lease', async () => {
  const h = makeHarness();
  const result = await attemptDaemonCleanMerge(baseArgs(h, {
    prBody: 'Protects-Against-Unsafe-Merge-Until-PR: #6767',
    fetchProtectivePredecessorStateImpl: async () => ({}),
  }));

  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
  assert.equal(result.reason, 'protective-predecessor-state-unreadable');
  assert.equal(h.calls.acquire, 0);
  assert.equal(h.calls.merge, 0);
});

test('protective predecessor: no declaration leaves common-case merge behavior untouched', async () => {
  const h = makeHarness();
  let protectorReads = 0;
  const result = await attemptDaemonCleanMerge(baseArgs(h, {
    prBody: 'ordinary PR body',
    fetchProtectivePredecessorStateImpl: async () => {
      protectorReads += 1;
      return { state: 'OPEN' };
    },
  }));

  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
  assert.equal(protectorReads, 0);
  assert.equal(h.calls.merge, 1);
});






test('AMASCALE: live eligibility is observed before lease contention, never on stale head', async () => {
  const h = makeHarness({ leaseAcquired: false });
  let observed = 0;
  const onEligibleImpl = ({ headSha }) => {
    assert.equal(headSha, HEAD);
    assert.equal(h.calls.acquire, 0);
    observed++;
  };
  const result = await attemptDaemonCleanMerge(baseArgs(h, { onEligibleImpl }));
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.DEFERRED);
  assert.equal(observed, 1);
  await attemptDaemonCleanMerge(baseArgs(makeHarness(), {
    liveGate: greenGate({ candidateHead: 'stale-head' }), onEligibleImpl,
  }));
  assert.equal(observed, 1);
});

test('AMASCALE: a failed metric observer cannot delay or prevent eligible merge', async () => {
  const h = makeHarness();
  const result = await attemptDaemonCleanMerge(baseArgs(h, {
    onEligibleImpl: () => { throw new Error('metric unavailable'); },
  }));
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
  assert.equal(h.calls.merge, 1);
});


test('OPSEV1-03 daemon records only verified exact-head actions and executed refusals', async () => {
  const receipts = [];
  const h = makeHarness();
  h.deps.fetchLiveGateImpl = async () => greenGate({ merged: h.calls.merge > 0 });
  await attemptDaemonCleanMerge(baseArgs(h, { writeMergeActionImpl: (receipt) => receipts.push(receipt) }));
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].merged, true);
  assert.equal(receipts[0].headSha, HEAD);
  const refused = makeHarness({ mergeResults: [{ exitCode: 1, stderr: 'permission denied' }] });
  await attemptDaemonCleanMerge(baseArgs(refused, { writeMergeActionImpl: (receipt) => receipts.push(receipt), receiptProducerClass: 'closer-hammer' }));
  assert.equal(receipts.length, 2);
  assert.equal(receipts[1].merged, false);
  assert.equal(receipts[1].producerClass, 'closer-hammer');
  const unknown = makeHarness();
  await attemptDaemonCleanMerge(baseArgs(unknown, { writeMergeActionImpl: (receipt) => receipts.push(receipt) }));
  assert.equal(receipts.length, 2);
});

for (const failure of ['TLS handshake timeout', 'unrecognized merge error']) {
  test(`daemon does not turn ${failure} into refusal evidence`, async () => {
    const h = makeHarness({ mergeResults: [{ exitCode: 1, stderr: failure }] });
    const receipts = [];
    const result = await attemptDaemonCleanMerge(baseArgs(h, {
      retryCap: 1, writeMergeActionImpl: receipt => receipts.push(receipt),
    }));
    assert.equal(result.merged, false);
    assert.equal(h.calls.merge, 1);
    assert.equal(receipts.length, 0);
  });
}

for (const authority of ['daemon-merge', 'ham-terminal-remediation']) {
  test(`${authority} supplies sanitized PR body plus trailers and audits rewrites`, async () => {
    const harness = makeHarness();
    const result = await attemptDaemonCleanMerge(baseArgs(harness, {
      prTitle: 'Fix #7732 regression',
      prBody: 'Fix: #7732\nResolves #7\nCloses https://github.com/o/r/pull/99',
      auditMetadata: { closureAuthority: authority, closeTrailers: 'Closed-By: hammer' },
    }));
    assert.equal(result.disposition, 'merged');
    assert.equal(harness.lastMergeCtx.body, 'Fix: PR #7732\nResolves #7\nCloses PR https://github.com/o/r/pull/99\n\nClosed-By: hammer');
    assert.equal(harness.lastMergeCtx.subject, 'Fix PR #7732 regression (#7)');
    assert.deepEqual(harness.calls.auditWrites[0].metadata.closingKeywordRewrites.map(r => r.referencedNumber), [7732, 7732, 99]);
  });
}

test('missing title defers before acquiring the merge lease or writing a placeholder', async () => {
  for (const prTitle of ['', '  \n']) {
    const harness = makeHarness();
    const result = await attemptDaemonCleanMerge(baseArgs(harness, { prTitle }));
    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.DEFERRED);
    assert.equal(result.reason, 'merge-title-missing');
    assert.equal(harness.calls.merge, 0);
    assert.equal(harness.calls.acquire, 0);
  }
});
function noCiArgs(h, overrides = {}) {
  return baseArgs(h, { noCiRepositories: ['o/r'], ...overrides });
}

test('no CI configured: clean daemon closes inline and records live evidence', async () => {
  const gate = greenGate({ requiredChecks: [] });
  const h = makeHarness({ liveGate: gate });
  let lookups = 0;
  const result = await attemptDaemonCleanMerge(noCiArgs(h, {
    liveGate: gate,
    verifyNoCiConfiguredImpl: async ({ head }) => {
      lookups++;
      return { reason: 'no CI configured', head };
    },
  }));
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
  assert.equal(lookups, 2);
  assert.equal(h.calls.merge, 1);
  assert.equal(h.calls.auditAppends.at(-1).attempt.ciConfiguration.reason, 'no CI configured');
});

for (const [name, verify] of [
  ['workflows or required checks exist', async () => null],
  ['GitHub permission fails', async () => { throw new Error('HTTP 403'); }],
  ['GitHub lookup times out', async () => { throw new Error('TLS handshake timeout'); }],
]) {
  test(`no CI exception fails closed when ${name}`, async () => {
    const gate = greenGate({ requiredChecks: [] });
    const h = makeHarness({ liveGate: gate });
    const result = await attemptDaemonCleanMerge(noCiArgs(h, { liveGate: gate, verifyNoCiConfiguredImpl: verify }));
    if (name === 'GitHub lookup times out') {
      assert.equal(result.reason, 'gate-read-failed');
      assert.equal(result.permanent, false);
    } else assert.ok(result.reasons.includes('ci-not-green'));
    assert.equal(h.calls.merge, 0);
  });
}

test('pending checks never use the no-CI exception', async () => {
  const gate = greenGate({ requiredChecks: [{ name: 'test', status: 'IN_PROGRESS', conclusion: null }] });
  const h = makeHarness({ liveGate: gate });
  const result = await attemptDaemonCleanMerge(noCiArgs(h, { liveGate: gate,
    verifyNoCiConfiguredImpl: async () => { throw new Error('must not query'); },
  }));
  assert.ok(result.reasons.includes('ci-not-green'));
  assert.equal(h.calls.merge, 0);
});

test('no-CI configuration is rechecked under lease and revocation prevents merge', async () => {
  const gate = greenGate({ requiredChecks: [] });
  const h = makeHarness({ liveGate: gate });
  let calls = 0;
  const result = await attemptDaemonCleanMerge(noCiArgs(h, { liveGate: gate,
    verifyNoCiConfiguredImpl: async () => ++calls === 1 ? { reason: 'no CI configured' } : null,
  }));
  assert.equal(calls, 2);
  assert.equal(h.calls.merge, 0);
  assert.equal(result.reason, 'gate-not-eligible');
  assert.equal(result.permanent, false);
  assert.equal(result.manualCloseRequired, false);
  assert.equal(h.calls.auditAppends.at(-1).attempt.permanent, false);
  const retry = await attemptDaemonCleanMerge(noCiArgs(h, { liveGate: gate,
    verifyNoCiConfiguredImpl: async () => ({ reason: 'no CI configured' }),
  }));
  assert.equal(retry.merged, true);
});

for (const [name, overrides] of [
  ['repository without operator opt-in', { noCiRepositories: [] }],
  ['opt-in for a different repository', { noCiRepositories: ['other/repo'] }],
  ['configured required context', { requiredCheckContexts: ['ci'] }],
  ['non-blocking finding', { reviewState: cleanReview({ nonBlockingFindingCount: 1 }), flags: { strictMode: false } }],
  ['stale reviewed head', { validatedHead: OTHER_HEAD }],
]) {
  test(`no-CI exception cannot authorize ${name}`, async () => {
    const gate = greenGate({ requiredChecks: [] });
    const h = makeHarness({ liveGate: gate });
    let lookups = 0;
    await attemptDaemonCleanMerge(noCiArgs(h, { liveGate: gate, ...overrides,
      verifyNoCiConfiguredImpl: async () => { lookups++; return { reason: 'no CI configured' }; },
    }));
    assert.equal(lookups, 0);
    assert.equal(h.calls.merge, 0);
  });
}

test('no-CI in-lease lookup failure exhausts as non-permanent and later tick retries same head', async () => {
  const gate = greenGate({ requiredChecks: [] });
  const h = makeHarness({ liveGate: gate });
  let lookups = 0;
  const warnings = [];
  const result = await attemptDaemonCleanMerge(noCiArgs(h, {
    liveGate: gate, retryCap: 2, logger: { warn: message => warnings.push(message) },
    verifyNoCiConfiguredImpl: async () => {
      if (++lookups === 1) return { reason: 'no CI configured' };
      throw new Error('TLS handshake timeout');
    },
  }));
  assert.equal(result.reason, 'gate-read-failed');
  assert.equal(result.permanent, false);
  assert.equal(result.manualCloseRequired, false);
  assert.equal(result.attempts, 2);
  assert.equal(h.calls.merge, 0);
  assert.equal(h.calls.release, 1);
  assert.equal(h.calls.auditAppends.at(-1).attempt.permanent, false);
  assert.equal(warnings.filter(message => message.includes('TLS handshake timeout')).length, 2);
  const retry = await attemptDaemonCleanMerge(noCiArgs(h, { liveGate: gate,
    verifyNoCiConfiguredImpl: async () => ({ reason: 'no CI configured' }),
  }));
  assert.equal(retry.merged, true);
});

test('no-CI in-lease lookup retries and can recover within the same tick', async () => {
  const gate = greenGate({ requiredChecks: [] });
  const h = makeHarness({ liveGate: gate });
  let lookups = 0;
  const result = await attemptDaemonCleanMerge(noCiArgs(h, { liveGate: gate, retryCap: 2,
    verifyNoCiConfiguredImpl: async () => {
      if (++lookups === 2) throw new Error('HTTP 503');
      return { reason: 'no CI configured' };
    },
  }));
  assert.equal(result.merged, true);
  assert.equal(lookups, 3);
  assert.equal(h.calls.merge, 1);
});

test('no-CI proof waives protection only for the declared repo with live proof', async () => {
  const gate = greenGate({ requiredChecks: [], branchProtectionRequiredContexts: [] });
  for (const [repo, proof, merged] of [
    ['o/r', { reason: 'no CI configured' }, true],
    ['other/repo', { reason: 'no CI configured' }, false],
    ['o/r', null, false],
  ]) {
    const h = makeHarness({ liveGate: gate });
    let lookups = 0;
    const result = await attemptDaemonCleanMerge(noCiArgs(h, { repo, liveGate: gate,
      branchProtectionRequired: true, branchProtectionRequiredContexts: [],
      verifyNoCiConfiguredImpl: async () => { lookups++; return proof; },
    }));
    assert.equal(result.merged, merged);
    assert.equal(h.calls.merge, merged ? 1 : 0);
    if (!merged) assert.ok(result.reasons.includes('branch-protection-missing-gate'));
    if (repo !== 'o/r') assert.equal(lookups, 0);
  }
  // Even declared repositories retain protection on the ordinary green-CI path.
  const h = makeHarness();
  const result = await attemptDaemonCleanMerge(noCiArgs(h, {
    liveGate: greenGate({ branchProtectionRequiredContexts: [] }),
    branchProtectionRequiredContexts: [],
    verifyNoCiConfiguredImpl: async () => assert.fail('green CI must not probe'),
  }));
  assert.deepEqual(result.reasons, ['branch-protection-missing-gate']);
});

test('permanently refused head never runs CI configuration probe', async () => {
  const gate = greenGate({ requiredChecks: [] });
  const h = makeHarness({ liveGate: gate, priorAudit: {
    repo: 'o/r', prNumber: 7, headSha: HEAD, doc: {
      closureAuthority: DAEMON_MERGE_CLOSURE_AUTHORITY, status: 'failed-without-merge',
      attempts: [{ reason: 'gate-not-eligible', permanent: true }],
    },
  } });
  const result = await attemptDaemonCleanMerge(noCiArgs(h, { liveGate: gate,
    verifyNoCiConfiguredImpl: async () => { assert.fail('probe must not run'); },
  }));
  assert.equal(result.reason, 'prior-daemon-terminal-failure');
  assert.equal(h.calls.acquire, 0);
});

for (const [name, overrides, reason] of [
  ['conflicting PR', { mergeable: 'CONFLICTING' }, 'pr-not-mergeable'],
  ['closed PR', { prState: 'CLOSED' }, 'pr-not-mergeable'],
  ['stale head', { candidateHead: OTHER_HEAD }, 'stale-head'],
  ['hold label', { labels: ['duplicate-family-hold'] }, 'duplicate-family-unresolved'],
]) {
  test(`no-CI probe failure cannot mask ${name}`, async () => {
    const gate = greenGate({ requiredChecks: [], ...overrides });
    const h = makeHarness({ liveGate: gate });
    const result = await attemptDaemonCleanMerge(noCiArgs(h, { liveGate: gate,
      verifyNoCiConfiguredImpl: async () => assert.fail('other eligibility misses must skip probe'),
    }));
    assert.equal(result.reason, 'not-eligible');
    assert.ok(result.reasons.includes(reason), JSON.stringify(result));
    assert.equal(h.calls.acquire, 0);
  });
}

test('ordinary ineligible permanently refused head retains reasons for hammer handoff', async () => {
  const gate = greenGate({ mergeable: 'CONFLICTING' });
  const h = makeHarness({ priorAudit: {
    repo: 'o/r', prNumber: 7, headSha: HEAD, doc: {
      closureAuthority: DAEMON_MERGE_CLOSURE_AUTHORITY, status: 'failed-without-merge',
      attempts: [{ reason: 'gate-not-eligible', permanent: true }],
    },
  } });
  const result = await attemptDaemonCleanMerge(baseArgs(h, { liveGate: gate }));
  assert.equal(result.reason, 'not-eligible');
  assert.deepEqual(result.reasons, ['pr-not-mergeable']);
});

for (const [name, live, expected] of [
  ['already merged', { merged: true }, 'merged'],
  ['head moved', { candidateHead: OTHER_HEAD }, 'stale-head'],
]) {
  test(`in-lease ${name} precedes no-CI probe`, async () => {
    const gate = greenGate({ requiredChecks: [] });
    const h = makeHarness({ liveGate: { ...gate, ...live } });
    let lookups = 0;
    const result = await attemptDaemonCleanMerge(noCiArgs(h, { liveGate: gate,
      verifyNoCiConfiguredImpl: async () => {
        assert.equal(++lookups, 1, 'in-lease probe must not run');
        return { reason: 'no CI configured' };
      },
    }));
    assert.equal(result.reason, expected);
    assert.equal(h.calls.merge, 0);
  });
}

test('CI appearing under the lease revokes no-CI without permanently locking the head', async () => {
  const gate = greenGate({ requiredChecks: [] });
  const pending = greenGate({ requiredChecks: [{ name: 'ci', status: 'IN_PROGRESS' }] });
  const h = makeHarness({ liveGate: pending });
  let lookups = 0;
  const result = await attemptDaemonCleanMerge(noCiArgs(h, { liveGate: gate,
    verifyNoCiConfiguredImpl: async () => { lookups++; return { reason: 'no CI configured' }; },
  }));
  assert.equal(lookups, 1);
  assert.equal(result.permanent, false);
  assert.equal(result.manualCloseRequired, false);
  assert.deepEqual(result.reasons, ['ci-not-green']);
  const retry = await attemptDaemonCleanMerge(noCiArgs(h, {
    ...h.deps, fetchLiveGateImpl: async () => greenGate(),
    verifyNoCiConfiguredImpl: async () => assert.fail('real green CI must not probe'),
  }));
  assert.equal(retry.merged, true);
});

test('newly concluded red CI after no-CI admission becomes a permanent refusal', async () => {
  const gate = greenGate({ requiredChecks: [] });
  const red = greenGate({ requiredChecks: [{ name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }] });
  const h = makeHarness({ liveGate: red });
  const result = await attemptDaemonCleanMerge(noCiArgs(h, { liveGate: gate,
    verifyNoCiConfiguredImpl: async () => ({ reason: 'no CI configured' }),
  }));
  assert.equal(result.merged, false);
  assert.equal(h.calls.merge, 0);
  assert.equal(result.permanent, true);
});
test('ordinary green CI keeps pre-lease no-CI evidence explicitly labeled as admission', async () => {
  const gate = greenGate({ requiredChecks: [] });
  const h = makeHarness();
  const result = await attemptDaemonCleanMerge(noCiArgs(h, { liveGate: gate,
    verifyNoCiConfiguredImpl: async () => ({ reason: 'no CI configured' }),
  }));
  assert.equal(result.merged, true);
  assert.equal(h.calls.auditWrites[0].metadata.ciConfigurationAdmission.reason, 'no CI configured');
  assert.equal(h.calls.auditWrites[0].metadata.ciConfiguration, undefined);
  assert.equal(h.calls.auditAppends.at(-1).attempt.ciConfiguration, undefined);
});

test('UNREGREPO-01: a live stacked-base hold releases the lease and permits a later same-head merge', async () => {
  for (const reason of ['stacked-base-merged', 'stacked-base-read-failed']) {
    const h = makeHarness();
    const held = await attemptDaemonCleanMerge(baseArgs(h, {
      runMergeImpl: async () => ({ exitCode: 1, stderr: reason,
        closureHold: { reason, needsOperator: reason === 'stacked-base-merged', retryAfterMs: 60_000 } }),
    }));
    assert.equal(held.reason, reason);
    assert.equal(held.permanent, false, 'retargeting must not leave a permanent merge tombstone');
    assert.equal(held.skipMergeAgent, true);
    assert.equal(h.calls.merge, 0);
    assert.equal(h.calls.release, 1);
    assert.equal(h.calls.auditAppends.at(-1).attempt.outcome, 'deferred');
    const resumed = await attemptDaemonCleanMerge(baseArgs(h));
    assert.equal(resumed.merged, true);
    assert.equal(h.calls.merge, 1);
  }
});

test('docs record failure defers with stderr, persists backoff and parks the exact head across ticks', async t => {
  const root = mkdtempSync(join(tmpdir(), 'docs-record-budget-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const h = makeHarness();
  const writes = h.deps.writeAuditImpl;
  h.deps.writeAuditImpl = args => { writes(args); return writeAmaAuditEntry(args); };
  const appends = h.deps.appendAuditImpl;
  h.deps.appendAuditImpl = args => { appends(args); return appendAmaAuditAttempt(args); };
  // Each invocation reopens the persisted history rather than keeping retry state.
  h.deps.readAuditImpl = readAmaAuditEntry;
  let time = Date.parse('2026-01-01T00:00:00Z'), records = 0;
  const run = (overrides = {}) => attemptDaemonCleanMerge(baseArgs(h, {
    hqRoot: root, docsFastPath: { headSha: HEAD },
    auditMetadata: { closureAuthority: 'docs-fast-path' },
    now: () => new Date(time).toISOString(),
    beforeMergeImpl: async () => {
      records++;
      throw Object.assign(new Error('record command failed'), { code: 25,
        stderr: 'synthetic store unavailable password=fixture-secret' });
    }, ...overrides,
  }));
  const handlers = process.listeners('unhandledRejection');
  const first = await run();
  assert.equal(first.disposition, 'deferred');
  assert.equal(first.reason, 'attestation-record-failed');
  assert.match(first.error, /exitCode=25; stderr=synthetic store unavailable/);
  assert.doesNotMatch(first.error, /fixture-secret/);
  assert.equal(h.calls.auditAppends.at(-1).attempt.outcome, 'deferred');
  assert.equal(h.calls.auditAppends.at(-1).attempt.exitCode, 25);
  const initialWrites = h.calls.auditWrites.length;
  assert.equal((await run()).reason, 'attestation-record-backoff');
  assert.equal(h.calls.auditWrites.length, initialWrites);
  assert.equal(records, 1);
  time += 60_000;
  assert.equal((await run()).reason, 'attestation-record-failed');
  assert.equal(records, 2);
  time += 119_999;
  assert.equal((await run()).reason, 'attestation-record-backoff');
  time++;
  assert.equal((await run()).reason, 'attestation-record-retry-exhausted');
  time += 24 * 60 * 60_000;
  const parked = await run();
  assert.equal(parked.reason, 'attestation-record-retry-exhausted');
  assert.equal(parked.needsOperator, true);
  assert.equal(readAmaAuditEntry(root, 'o/r', 7, HEAD).attempts.at(-1).parkReason, 'attestation-record-retry-exhausted');
  assert.equal(records, 3);
  assert.equal(h.calls.merge, 0);
  assert.equal(h.calls.release, 3);
  // A different head owns a new budget; every live eligibility check still runs.
  const moved = await run({ validatedHead: 'b'.repeat(40), liveGate: { ...greenGate(), candidateHead: 'b'.repeat(40) },
    fetchLiveGateImpl: async () => ({ ...greenGate(), candidateHead: 'b'.repeat(40) }),
    beforeMergeImpl: async () => { records++; } });
  assert.equal(moved.merged, true);
  assert.equal(records, 4);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(process.listeners('unhandledRejection'), handlers);
});

test('record rejection remains deferred when writing its failure audit also fails', async () => {
  const h = makeHarness();
  const result = await attemptDaemonCleanMerge(baseArgs(h, {
    beforeMergeImpl: async () => { throw Object.assign(new Error('synthetic rejection'), { code: 26, stderr: 'synthetic cause' }); },
    appendAuditImpl: () => { throw new Error('synthetic audit unavailable'); },
  }));
  assert.equal(result.reason, 'attestation-failure-audit-unavailable');
  assert.match(result.error, /exitCode=26; stderr=synthetic cause/);
  assert.equal(h.calls.merge, 0);
  assert.equal(h.calls.release, 1);
});

test('docs record retry budget includes legacy failures and refuses an unreadable audit', async () => {
  for (const unreadable of [false, true]) {
    const h = makeHarness();
    const result = await attemptDaemonCleanMerge(baseArgs(h, {
      docsFastPath: { headSha: HEAD },
      readAuditImpl: () => {
        if (unreadable) throw new Error('synthetic unreadable audit');
        return { status: 'failed-without-merge', closureAuthority: 'docs-fast-path',
          attempts: Array.from({ length: 3 }, () => ({ outcome: 'failed-without-merge',
            reason: 'attestation-record-failed', permanent: false })) };
      },
      beforeMergeImpl: () => assert.fail('record budget must prevent subprocess creation'),
    }));
    assert.equal(result.disposition, 'deferred');
    assert.equal(result.reason, unreadable ? 'attestation-retry-state-unreadable' : 'attestation-record-retry-exhausted');
    assert.equal(h.calls.acquire, 0);
    assert.equal(h.calls.auditWrites.length, 0);
  }
});
test('daemon release carries success, transient pre-merge failure and permanent refusal outcomes', async () => {
  for (const kind of ['merged', 'attestation-record-failed', 'permanent-merge-rejection']) {
    const h = makeHarness({ mergeResults: kind === 'permanent-merge-rejection'
      ? [{ exitCode: 1, stderr: 'HTTP 403 forbidden' }] : undefined });
    const args = baseArgs(h);
    if (kind === 'attestation-record-failed') args.beforeMergeImpl = async () => { throw new Error('synthetic failure'); };
    const result = await attemptDaemonCleanMerge(args);
    assert.equal(result.reason, kind);
    assert.deepEqual(h.releaseOutcome, { merged: kind === 'merged',
      terminal: kind === 'permanent-merge-rejection', yielded: kind === 'attestation-record-failed', reason: kind });
  }
});

test('repeated daemon gate read failures back off without parking and recover on the same head', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'daemon-transient-release-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const h = makeHarness();
  const identity = { rootDir, repo: 'fixture/repo', base: 'main' };
  let seconds = 0;
  const now = () => new Date(Date.parse('2026-06-20T18:00:00Z') + seconds * 1000).toISOString();
  h.deps.acquireLeaseImpl = async () => acquireDaemonMergeLease({ ...identity,
    holderPr: 7702, holderHead: HEAD, holderPid: process.pid, holderHost: hostname(), now: now() });
  h.deps.releaseLeaseImpl = (lease, outcome) => releaseMergeLease({ rootDir, ...lease, ...outcome, now: now() });
  // Admission sees green; the subsequent in-lease read is transiently unavailable.
  for (let i = 0; i < 6; i++) {
    h.deps.fetchLiveGateImpl = async () => { throw new Error('HTTP 503'); };
    const result = await attemptDaemonCleanMerge(baseArgs(h));
    assert.equal(result.reason, 'gate-read-failed');
    assert.equal(result.leaseAcquired, true);
    const [retry] = readMergeLeaseAttempts(rootDir, identity);
    assert.equal(retry.parkedReason, null);
    assert.equal(retry.consecutiveNoMergeReleases, 0);
    seconds += 300;
  }
  h.deps.fetchLiveGateImpl = async () => greenGate();
  assert.equal((await attemptDaemonCleanMerge(baseArgs(h))).merged, true);
});

for (const abortAt of ['entry', 'preflight']) {
  for (const refreshed of [false, true]) {
    test(`pre-registration abort at ${abortAt} fences entry cleanup; refresh=${refreshed}`, async t => {
      const rootDir = mkdtempSync(join(tmpdir(), 'aborted-reservation-'));
      t.after(() => rmSync(rootDir, { recursive: true, force: true }));
      const lane = { rootDir, repo: 'fixture/repo', base: 'main', holderPid: process.pid };
      const held = acquireMergeLease({ ...lane, holderPr: 1, holderHead: 'held' });
      const target = { ...lane, holderPr: 2, holderHead: HEAD };
      const now = new Date().toISOString();
      const original = acquireDaemonMergeLease({ ...target, now }).waiter;
      const closer = { ...lane, holderPr: 3, holderHead: 'ready', registerWaiter: true, waiterId: 'ready' };
      const queuedCloser = acquireMergeLease(closer).waiter;
      const controller = new AbortController();
      let refresh;
      if (abortAt === 'entry') controller.abort(new Error('deadline'));
      await assert.rejects(withDaemonMergeReservation({
        ...lane, pr: 2, head: HEAD, signal: controller.signal,
      }, async () => {
        if (refreshed) refresh = acquireDaemonMergeLease({ ...target, now }).waiter;
        if (abortAt === 'preflight') {
          controller.abort(new Error('deadline'));
          assert.deepEqual(readMergeLeaseWaiters(rootDir, lane),
            refreshed ? [refresh, queuedCloser] : [queuedCloser], 'abort withdraws immediately');
        }
        controller.signal.throwIfAborted();
      }), error => {
        assert.equal(error, controller.signal.reason);
        return true;
      });
      if (refresh) {
        assert.equal(refresh.updatedAt, original.updatedAt);
        assert.notEqual(refresh.registrationId, original.registrationId);
      }
      assert.deepEqual(readMergeLeaseWaiters(rootDir, lane),
        refreshed ? [refresh, queuedCloser] : [queuedCloser], 'settlement preserves a newer registration');
      assert.equal(releaseMergeLease({ rootDir, ...held.lease, merged: true }).released, true);
      assert.equal(acquireMergeLease(closer).acquired, !refreshed, 'surviving requests retain FIFO service');
    });
  }
}

for (const aborted of [false, true]) {
  test(`in-lease interruption release distinguishes cancellation; aborted=${aborted}`, async () => {
    const h = makeHarness();
    const controller = new AbortController();
    const error = new Error(aborted ? 'deadline' : 'unexpected retry failure');
    h.deps.fetchLiveGateImpl = async () => { throw new Error('gate unavailable'); };
    h.deps.sleep = async () => {
      if (aborted) controller.abort(error);
      throw error;
    };
    await assert.rejects(attemptDaemonCleanMerge(baseArgs(h, { signal: controller.signal })), error);
    assert.equal(h.calls.acquire, 1);
    assert.equal(h.calls.release, 1);
    assert.equal(h.calls.merge, 0);
    assert.equal(h.releaseOutcome.yielded, aborted);
    assert.equal(h.releaseOutcome.reason, aborted ? 'operation-aborted' : 'holder-exception');
  });
}

test('cancellation preserves an explicit in-lease release outcome', async () => {
  const h = makeHarness();
  const controller = new AbortController();
  h.deps.fetchLiveGateImpl = async () => {
    controller.abort(new Error('deadline'));
    throw controller.signal.reason;
  };
  const result = await attemptDaemonCleanMerge(baseArgs(h, { signal: controller.signal, retryCap: 1 }));
  assert.equal(result.reason, 'gate-read-failed');
  assert.equal(h.releaseOutcome.reason, 'gate-read-failed');
  assert.equal(h.releaseOutcome.yielded, true);
  assert.equal(h.calls.release, 1);
});

test('drafted daemon reservation withdraws on next pass and cannot block a ready closer', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'draft-reservation-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const target = { rootDir, repo: 'fixture/repo', base: 'main', holderPid: process.pid, holderHost: hostname() };
  const held = acquireMergeLease({ ...target, holderPr: 1, holderHead: 'held' });
  acquireDaemonMergeLease({ ...target, holderPr: 2, holderHead: HEAD });
  const closer = { ...target, holderPr: 3, holderHead: 'ready', registerWaiter: true, waiterId: 'ready' };
  acquireMergeLease(closer);
  const h = makeHarness({ liveGate: greenGate({ isDraft: true }) });
  const result = await withDaemonMergeReservation({ ...target, pr: 2, head: HEAD },
    () => attemptDaemonCleanMerge(baseArgs(h, { liveGate: greenGate({ isDraft: true }) })));
  assert.equal(result.reason, 'pr-is-draft');
  assert.equal(h.calls.acquire, 0);
  assert.deepEqual(readMergeLeaseWaiters(rootDir, target).map(w => w.pr), [3]);
  releaseMergeLease({ rootDir, ...held.lease, merged: true });
  assert.equal(acquireMergeLease(closer).acquired, true);
});

test('daemon mirrors its own and external merges only after exact-head confirmation', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'daemon-merge-mirror-'));
  const db = openReviewStateDb(rootDir);
  t.after(() => { db.close(); rmSync(rootDir, { recursive: true, force: true }); });
  ensureReviewStateSchema(db);
  const repo = 'fixture/repo';
  const mergedAt = new Date(2000).toISOString();
  const insert = db.prepare(`INSERT INTO reviewed_prs
    (repo, pr_number, reviewed_at, reviewer, revision_ref) VALUES (?, ?, ?, 'fixture', ?)`);
  const mergedGate = greenGate({ prState: 'MERGED', merged: true });
  const receipts = [];
  for (const [prNumber, outcome, verification] of [
    [1, 'merged', mergedGate],
    [2, 'already-merged', mergedGate],
    [3, 'live-merged', mergedGate],
    [4, 'merged', new Error('verification unavailable')],
    [5, 'live-merged', greenGate({ prState: 'MERGED', candidateHead: 'different-head' })],
  ]) {
    insert.run(repo, prNumber, mergedAt, HEAD);
    const harness = makeHarness({
      mergeResults: [outcome === 'already-merged' ? { exitCode: 1, stderr: 'already merged' } : { exitCode: 0 }],
      liveGateSequence: [outcome === 'live-merged' ? mergedGate : greenGate(), verification],
    });
    const result = await attemptDaemonCleanMerge(baseArgs(harness, {
      rootDir, repo, prNumber, now: () => mergedAt, writeMergeActionImpl: receipt => receipts.push(receipt),
    }));
    assert.equal(result.remoteMergedConfirmed, prNumber <= 3);
  }
  assert.deepEqual(receipts.map(receipt => receipt.prNumber), [1]);
  assert.deepEqual(db.prepare('SELECT pr_state, merged_at, terminal_sync_pending FROM reviewed_prs ORDER BY pr_number').all(), [
    { pr_state: 'merged', merged_at: mergedAt, terminal_sync_pending: 1 },
    { pr_state: 'merged', merged_at: null, terminal_sync_pending: 1 },
    { pr_state: 'merged', merged_at: null, terminal_sync_pending: 1 },
    { pr_state: 'open', merged_at: null, terminal_sync_pending: 0 },
    { pr_state: 'open', merged_at: null, terminal_sync_pending: 0 },
  ]);
});

for (const outcome of ['merged', 'already-merged', 'live-merged']) {
  test(`inline ${outcome} records closure-lag terminal state before receipt verification`, async (t) => {
    const rootDir = mkdtempSync(join(tmpdir(), 'closure-lag-inline-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const args = { rootDir, repo: 'fixture/repo', prNumber: 1, headSha: HEAD, logger: {} };
    await observeClosureLag({ ...args, eligible: true, now: 1000 });
    const harness = makeHarness({
      mergeResults: [outcome === 'already-merged' ? { exitCode: 1, stderr: 'already merged' } : { exitCode: 0 }],
      liveGateSequence: [outcome === 'live-merged' ? greenGate({ merged: true, prState: 'MERGED' }) : greenGate(),
        new Error('verification unavailable')],
    });
    const result = await attemptDaemonCleanMerge(baseArgs(harness, {
      rootDir, repo: args.repo, prNumber: args.prNumber, now: () => new Date(2000).toISOString(),
    }));
    assert.equal(result.merged, true);
    assert.equal(result.remoteMergedConfirmed, false);
    assert.equal(result.mergedAt, new Date(2000).toISOString());
    const state = JSON.parse(readFileSync(join(rootDir, 'data', 'ama-closure-lag', 'state.json'), 'utf8'));
    assert.equal(state.prs['fixture/repo#1'].terminal, true);
    assert.equal(state.prs['fixture/repo#1'].headSha, HEAD);
    assert.equal(state.samples.length, 1);
    assert.equal(state.samples[0].lagMs, 1000);
  });
}

for (const kind of ['primary', 'secondary', 'deferred']) test(`daemon retains ${kind} evidence when merge execution throws`, async () => {
  const err = Object.assign(new Error('HTTP 403 forbidden'), kind === 'deferred'
    ? { budgetDeferred: true } : { githubRateLimitKind: kind });
  const harness = makeHarness({ mergeResults: [err, { exitCode: 0 }] });
  const result = await attemptDaemonCleanMerge(baseArgs(harness));
  assert.equal(result.merged, true);
  assert.equal(harness.calls.merge, 2);
  assert.equal(harness.calls.sleeps.length, 1);
});

test('RDXMERGEOFF-02: listed repository records one refusal before gate reads or leases', async () => {
  for (const repo of ['example-org/example-repo', 'Example-Org/Example-Repo',
    'HOST/Example-Org/Example-Repo', 'https://github.com/example-org/example-repo.git']) {
    const harness = makeHarness();
    const result = await attemptDaemonCleanMerge(baseArgs(harness, { repo,
      disabledRepositories: ['EXAMPLE-ORG/EXAMPLE-REPO'] }));
    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
    assert.equal(result.reason, 'merge-disabled-for-repository');
    assert.equal(result.permanent, true);
    assert.equal(result.merged, false);
    assert.equal(result.auditWritten, true);
    assert.equal(harness.calls.merge, 0);
    assert.equal(harness.calls.fetchLiveGate, 0);
    assert.equal(harness.calls.acquire, 0);
    assert.equal(harness.calls.release, 0);
    assert.equal(harness.calls.auditWrites.length, 1);
    assert.equal(harness.calls.auditAppends.length, 0);
    assert.deepEqual(harness.calls.auditWrites[0].attempt, {
      outcome: 'failed-without-merge', path: DAEMON_MERGE_CLOSURE_AUTHORITY,
      attemptPhase: 'repository-merge-disabled', reason: 'merge-disabled-for-repository', validatedHead: HEAD,
    });
  }
});

test('RDXMERGEOFF-02: an unreadable refusal audit cannot permit a daemon merge', async () => {
  const harness = makeHarness();
  const result = await attemptDaemonCleanMerge(baseArgs(harness, { repo: 'example-org/example-repo',
    disabledRepositories: ['example-org/example-repo'], writeAuditImpl: () => { throw new Error('synthetic failure'); } }));
  assert.equal(result.reason, 'merge-disabled-for-repository');
  assert.equal(result.auditWritten, false);
  assert.equal(result.permanent, true);
  assert.equal(harness.calls.merge, 0);
  assert.equal(harness.calls.acquire, 0);
});

test('RDXMERGEOFF-02: unlisted daemon result and audit attempts are byte-identical', async () => {
  const without = makeHarness(), unlisted = makeHarness();
  const deterministic = { repo: 'home-org/other-repo', now: () => '2030-01-01T00:00:00.000Z' };
  const before = await attemptDaemonCleanMerge(baseArgs(without, deterministic));
  const after = await attemptDaemonCleanMerge(baseArgs(unlisted, { ...deterministic,
    disabledRepositories: ['example-org/example-repo'] }));
  assert.equal(before.merged, true);
  assert.equal(JSON.stringify(after), JSON.stringify(before));
  assert.equal(JSON.stringify(unlisted.calls), JSON.stringify(without.calls));
});


for (const [state, observedHead] of [['merged', HEAD], ['closed', HEAD], ['open', OTHER_HEAD]]) {
  test(`a writer hold yields to a definitive ${state}/${observedHead.slice(0, 8)} observation`, async t => {
    const rootDir = mkdtempSync(join(tmpdir(), 'daemon-writer-terminal-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const h = makeHarness({ liveGate: greenGate({ prState: state.toUpperCase(),
      merged: state === 'merged', candidateHead: observedHead }) });
    h.auditStore.set(`o/r#7@${HEAD}`, { status: 'deferred', attempts: [{
      outcome: 'deferred', reason: 'merge-writer-deferred', attemptPhase: 'hammer-gh-pr-merge', validatedHead: HEAD,
      mergeWriter: { baseSha: 'b'.repeat(40), baseRef: 'main', write: 'unknown', readback: 'unavailable' },
    }] });
    const result = await attemptDaemonCleanMerge(baseArgs(h, { rootDir, hqRoot: rootDir,
      readWriterIdentityImpl: async () => ({ prState: state, headSha: observedHead,
        baseBranch: 'main', baseSha: 'b'.repeat(40) }) }));
    assert.notEqual(result.reason, 'merge-writer-deferred');
    assert.equal(h.calls.merge, 0, 'a definitive terminal or moved target must not get a duplicate merge');
  });
}

test('agent-os-hq serializes an omitted termination signal as null', async () => {
  const adapter = createAgentOsHqReviewerRuntimeAdapter();
  const result = await adapter.spawnRemediator();
  assert.equal(result.signal, null);
  assert.equal(JSON.parse(JSON.stringify(result)).signal, null);
});

test('cli-direct serializes an omitted termination signal as null on preflight failure', async () => {
  const adapter = createCliDirectReviewerRuntimeAdapter({
    preflightImpl: async () => { throw new Error('fixture preflight failure'); },
  });
  const result = await adapter.spawnReviewer({ model: 'claude', sessionUuid: 'exit-signal-fixture' });
  assert.match(result.stderrTail, /fixture preflight failure/);
  assert.equal(result.signal, null);
  assert.equal(JSON.parse(JSON.stringify(result)).signal, null);
});

test('a posted-review step without a deadline receives an undefined AbortSignal', async () => {
  await timePostedReviewStep('fixture', 'fixture', {}, ({ signal }) => {
    assert.equal(signal, undefined);
  });
});

function nullAbortSignalCalls(source) {
  const offenders = [];
  const isNull = node => node?.type === 'Literal' && node.value === null;
  function nullDefaultParameters(params) {
    const bindings = new Map();
    for (const param of params) {
      const pattern = param.type === 'AssignmentPattern' ? param.left : param;
      const entries = pattern.type === 'ObjectPattern' ? pattern.properties.map(property => property.value) : [param];
      for (const entry of entries) {
        const binding = entry?.type === 'AssignmentPattern' ? entry.left : entry;
        if (binding?.type === 'Identifier') bindings.set(binding.name, isNull(entry.right));
      }
    }
    return bindings;
  }

  function canPassNull(node, parameters) {
    if (isNull(node)) return true;
    if (node?.type === 'ConditionalExpression') {
      return canPassNull(node.consequent, parameters) || canPassNull(node.alternate, parameters);
    }
    if (node?.type === 'LogicalExpression' && ['||', '??'].includes(node.operator)) {
      return canPassNull(node.right, parameters);
    }
    if (node?.type !== 'Identifier') return false;
    const scope = parameters.find(bindings => bindings.has(node.name));
    return scope?.get(node.name) === true;
  }

  function walk(node, scopes, parameters) {
    if (node.params) parameters = [nullDefaultParameters(node.params), ...parameters];
    if (node.type === 'Program' || node.type === 'BlockStatement') {
      scopes = [node.body, ...scopes];
    }
    if (node.type === 'CallExpression'
      && /^(?:execFile\w*|spawn(?:Sync)?|fetch)$/.test(node.callee.name ?? node.callee.property?.name)) {
      for (const arg of node.arguments) {
        const options = arg.type === 'Identifier'
          ? scopes.flatMap(body => body.filter(statement => statement.type === 'VariableDeclaration'))
            .flatMap(statement => statement.declarations)
            .find(declaration => declaration.start < arg.start && declaration.id.name === arg.name)?.init
          : arg;
        if (options?.type === 'ObjectExpression' && options.properties.some(property =>
          (property.key?.name ?? property.key?.value) === 'signal'
          && canPassNull(property.value, parameters))) {
          offenders.push(node.loc.start.line);
        }
      }
    }
    for (const value of Object.values(node)) {
      for (const child of Array.isArray(value) ? value : [value]) {
        if (child?.type) walk(child, scopes, parameters);
      }
    }
  }

  walk(parse(source, { ecmaVersion: 'latest', sourceType: 'module', locations: true }), [], []);
  return offenders;
}

test('AbortSignal scan detects null options at process and fetch calls', () => {
  assert.deepEqual(nullAbortSignalCalls([
    'function result({ signal = null }) { return { signal: signal ?? null }; }',
    'execFile(bin, args, { signal: null });',
    'spawn(bin, args, { signal: controller?.signal || null });',
    'const opts = { signal: controller?.signal ?? null };',
    'fetch(url, opts);',
    'fetch(url, { signal: controller?.signal });',
    'function run({ signal = null }) { execFile(bin, args, { signal }); }',
    'function runAlias({ signal: abort = null }) { fetch(url, { signal: abort }); }',
    'function runConditional(signal) { spawn(bin, args, { signal: ready ? signal : null }); }',
    'function shadow(signal = null) { function inner(signal) { fetch(url, { signal }); } }',
  ].join('\n')), [2, 3, 5, 7, 8, 9]);
});

test('no src module passes null or a null fallback as a process or fetch AbortSignal', () => {
  const root = new URL('../src/', import.meta.url);
  const offenders = [];
  for (const entry of readdirSync(root, { recursive: true })) {
    if (!/\.m?js$/.test(entry)) continue;
    const text = readFileSync(new URL(entry, root), 'utf8');
    offenders.push(...nullAbortSignalCalls(text).map(line => `${entry}:${line}`));
  }
  assert.deepEqual(offenders, []);
});
