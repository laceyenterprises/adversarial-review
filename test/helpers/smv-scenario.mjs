// Child of smv-smoke: only synthetic records and file-protocol Git are permitted.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os, { userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import net from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
// Smoke scenarios pin nominal deadlines on a synthetic idle host.
os.loadavg = () => [0, 0, 0];
net.Socket.prototype.connect = () => { throw new Error('SMV network boundary refused'); };
globalThis.fetch = () => { throw new Error('SMV fetch boundary refused'); };
syncBuiltinESMExports();
const { createFixtureStubReviewerRuntimeAdapter } = await import('../../src/adapters/reviewer-runtime/fixture-stub/index.mjs');
const { readReviewerRunRecord, writeReviewerRunRecord } = await import('../../src/adapters/reviewer-runtime/run-state.mjs');
const { createNoProgressLaneGate } = await import('../../src/posted-review-row.mjs');
const { readNoProgressLane } = await import('../../src/watcher-no-progress-lane.mjs');
const { observeClosureWait } = await import('../../src/ama/closure-wait.mjs');
const { watcherTick, cleanBody } = await import('./smv-watcher.mjs');
const { buildFollowUpJob, createFollowUpJob, claimNextFollowUpJob, readFollowUpJob, requeueFollowUpJobForNextRound, writeFollowUpJob } = await import('../../src/follow-up-jobs.mjs');
const { consumeFollowUpJobsUntilCapacity, consumeNextFollowUpJob } = await import('../../src/follow-up-remediation.mjs');
const { AMA_CLOSER_PENDING_LEASE_RECLAIM_AGE_MS, acquireAmaCloserLease, updateAmaCloserLease, readAmaCloserLease, isHeldAmaCloserLease, isReclaimablePendingAmaCloserLease } = await import('../../src/ama/closer-lease.mjs');
const { maybeDispatchAmaCloser, readAmaCloserDispatchRecord, reconcileAmaCloserLeaseAsync, findActiveAmaCloserLaunches, settleRefusedHammerWake,
  updateAmaCloserDispatchRecord, __testables__ } = await import('../../src/ama/dispatch-closer.mjs');
const { reconcilePreReceiptIntent } = await import('../../src/ama/pre-receipt-intent.mjs');
const { requestEligibleHammerWake } = await import('../../src/hammer-wake.mjs');
const { deriveNextActionSnapshot, nextAction } = await import('../../src/pr-next-action.mjs');
const { evaluateHammerRetryCap } = await import('../../src/ama/hammer-retry-cap.mjs');
const { shadowNextAction } = await import('../../src/pr-next-action-shadow.mjs');
const { routeCappedReviewToClosure } = await import('../../src/hamclose-review-admission.mjs');
const { handoffHammerReview } = await import('../../bin/hammer-review-handoff.mjs');
const { guardRereviewCiBeforeReviewer } = await import('../../src/reviewer-ci-admission.mjs');
const { openReviewStateDb, ensureReviewStateSchema, requestReviewRereview } = await import('../../src/review-state.mjs');
const { prepareMarkRereviewCiBlocked, prepareMarkAttemptStarted, prepareMarkPosted,
  prepareReleaseUnsettledPostedReview } = await import('../../src/review-state-statements.mjs');
const { requeuePostedReviewWithoutHead } = await import('../../src/posted-review-head-repair.mjs');
const { closureOwnerFromDecision } = await import('../../src/ama/closure-owner.mjs');
const { cases: actionCases, matrixPair } = await import('./next-action-matrix.mjs');
const { default: classifyRescue } = await import('../../src/merge-agent-rescue-classifier.mjs');
const { closeoutRereview } = await import('../../src/remediation-closeout.mjs');
const { isEligibleForAmaClosure } = await import('../../src/ama/eligibility.mjs');
const { fetchHammerHeadRange, fleetCommitIdentityMatches } = await import('../../src/ama/hammer-head-validation.mjs');
const { dispatchReadTransport } = await import('../../src/dispatch-read-client.mjs');
const { registryProducerSdk } = await import('./registry-classes-fixture.mjs');
const registrySdk = registryProducerSdk(dispatchReadTransport.sdk());
dispatchReadTransport.sdk = () => registrySdk;
const rootDir = process.cwd(), repo = 'fixture/repo', prNumber = 7;
const quiet = { log() {}, info() {}, warn() {}, error() {} };
const refuse = () => { throw new Error('unexpected worker/GitHub/notification boundary'); };
const drain = { rootDir, promptTemplate: 'synthetic', maxConcurrent: 1, log: quiet, logger: quiet,
  guardStackedBaseImpl: async () => null,
  quotaHoldRevalidator: () => ({ available: true }), requestWatcherWakeImpl: () => ({ requested: true }),
  execFileImpl: refuse, spawnImpl: refuse, deliverAlertImpl: refuse, postCommentImpl: refuse };
const gitDir = join(rootDir, 'git'); mkdirSync(gitDir);
const git = (...args) => execFileSync('git', ['-C', gitDir, ...args], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, GIT_AUTHOR_NAME: 'Synthetic Author', GIT_AUTHOR_EMAIL: 'author@example.invalid',
    GIT_COMMITTER_NAME: 'Synthetic Committer', GIT_COMMITTER_EMAIL: 'committer@example.invalid' } }).trim();
git('init', '-q', '-b', 'main'); git('commit', '-q', '--allow-empty', '-m', 'Synthetic base');
const base = git('rev-parse', 'HEAD');
git('init', '--bare', '-q', join(rootDir, 'remote.git')); git('remote', 'add', 'origin', join(rootDir, 'remote.git')); git('push', '-q', 'origin', 'main');
git('checkout', '-q', '-b', 'synthetic'); writeFileSync(join(gitDir, 'fixture.txt'), 'synthetic change\n'); git('add', 'fixture.txt'); git('commit', '-q', '-m', 'Synthetic unsigned change');
let headSha = git('rev-parse', 'HEAD');
assert.equal(git('show', '-s', '--format=%G?', headSha), 'N');
const identity = () => ({ rootDir, repo, prNumber, headSha });
const store = { merged: false };
// Match the offline suite's no-org config even when the smoke is invoked
// directly from the production checkout. Any actual token mint is unexpected.
const { createGithubOwnerTokenSelector, githubOwnerTokens } = await import('../../src/github-owner-token.mjs');
Object.assign(githubOwnerTokens, createGithubOwnerTokenSelector({ readHomeOwner: () => null, mint: refuse }));
const tick = (overrides = {}) => watcherTick({ ...identity(), evidence: { headSha, hasHammerCommits: false }, store,
  row: { review_status: 'posted', reviewer_head_sha: headSha, reviewer: 'gemini', review_body: cleanBody },
  runMerge: async expected => { assert.equal(expected, headSha); git('checkout', '-q', 'main'); git('merge', '--ff-only', expected); git('push', '-q', 'origin', 'main'); }, ...overrides });
const scenario = process.argv[2];
let evidence = {};
if (scenario === 'clean') {
  // LRQSTATUS-01: scheduling terminality does not release a parked PR owner.
  const { launchRequestInFlight, launchRequestOwned, launchRequestMeaning } = await import('../../src/ama/launch-request-status.mjs');
  // GSR-03: suspended work retains ownership without becoming parked or terminal.
  const suspended = { ok: true, row: { status: 'suspended' } };
  assert.equal(launchRequestMeaning(suspended.row).terminal, false);
  assert.equal(launchRequestMeaning(suspended.row).succeeded, false);
  assert.equal(launchRequestMeaning(suspended.row).parked, false);
  assert.equal(launchRequestInFlight(suspended), true);
  assert.equal(launchRequestOwned(suspended), true);
  assert.equal(launchRequestMeaning({ status: 'succeeded', terminal: false, succeeded: false }).terminal, false);
  assert.equal(launchRequestMeaning({ status: 'succeeded', succeeded: false }).succeeded, false);
  assert.equal(launchRequestMeaning({ status: null, terminal: true, succeeded: false }).terminal, true);
  assert.equal(launchRequestMeaning({ status: null, terminal: true, succeeded: false }).succeeded, false);
  const { normalizeWorkerTerminalEvent, workerTerminalEventToDispatchStatus, parseHqDispatchStatus } = await import('../../src/remediation-hq-dispatch.mjs');
  for (const payload of [{ terminal: true, succeeded: true }, { terminal: true, succeeded: false },
    { status: 'succeeded', terminal: true, succeeded: false }]) {
    const event = normalizeWorkerTerminalEvent('health.worker.terminal.synthetic', payload);
    assert.equal(event.terminal, true);
    assert.equal(event.succeeded, payload.succeeded);
    const projected = workerTerminalEventToDispatchStatus(event);
    assert.equal(projected.succeeded, payload.succeeded);
    const probed = parseHqDispatchStatus(JSON.stringify(payload));
    assert.equal(launchRequestMeaning(probed).terminal, true);
    assert.equal(launchRequestMeaning(probed).succeeded, payload.succeeded);
  }
  assert.equal(launchRequestMeaning('completed').status, null);
  assert.equal(launchRequestMeaning('blocked_needs_decision').succeeded, false);
  const { launchHoldsCloserCapacity } = await import('../../src/ama/closure-capacity.mjs');
  for (const status of ['blocked_needs_decision', 'waiting_approval', 'waiting_input']) {
    const probe = { ok: true, row: { status } };
    assert.equal(launchRequestInFlight(probe), false);
    assert.equal(launchRequestOwned(probe), true);
    assert.equal(launchHoldsCloserCapacity(probe.row), false);
    const parkedRoot = join(rootDir, status);
    const receipt = { repo, prNumber, headSha };
    acquireAmaCloserLease({ rootDir: parkedRoot, ...receipt });
    updateAmaCloserLease({ rootDir: parkedRoot, ...receipt, status: 'dispatched', lrqId: 'resumed' });
    updateAmaCloserLease({ rootDir: parkedRoot, ...receipt, status: 'terminal', terminalOutcome: 'deferred' });
    updateAmaCloserDispatchRecord(parkedRoot, receipt, () => ({ ...receipt,
      state: 'dispatched', launchRequestId: 'resumed', lastObservedStatus: status }));
    let resumedProbe = { ok: true, row: { status: 'running' } };
    for (let poll = 0; poll < 2; poll++) {

      const dispatch = await maybeDispatchAmaCloser({ cfg: { enabled: true }, prMetadata: receipt,
        dispatchContext: { rootDir: parkedRoot, hqRoot: join(parkedRoot, 'hq'), repo },
        readLaunchRequestStatusImpl: async () => resumedProbe,
        execFileImpl: refuse, cleanupScratchImpl: refuse, logger: quiet });
      assert.equal(dispatch.skipMergeAgent, true);
      assert.equal(dispatch.reason, 'dispatch-status-running');
      assert.equal(readAmaCloserDispatchRecord(parkedRoot, receipt).lastObservedStatus, 'running');
    }
    const resumedActive = await findActiveAmaCloserLaunches(parkedRoot, {
      readLaunchRequestStatusImpl: async () => resumedProbe, cleanupScratchImpl: refuse });
    assert.equal(resumedActive.length, 1);
    assert.equal(resumedActive[0].holdsCapacity, true);
    resumedProbe = { ok: true, row: { status: 'canceled' } };
    assert.equal(launchRequestOwned(resumedProbe), false);
  }

  // CEILINGOWNER-01: a head-bound recommendation respects capped admission.
  const reviewState = { verdict: 'approved', headSha: base, blockingFindingCount: 0,
    blockingFindingState: 'known', nonBlockingFindingCount: 0, nonBlockingFindingState: 'known' };
  const closureInput = { reviewState, currentHead: headSha, roundsLeft: false, reviewCeilingReached: true };
  const closerAuthoredStale = { currentHead: headSha, reviewedHead: base,
    decision: 'rereview-exact-head', carryForward: false };

  const { resolveClosureNextAction } = await import('../../src/ama/closure-next-action.mjs');
  const cappedHead = await resolveClosureNextAction({
    input: { ...closureInput, attested: true, closerAuthoredStale, checks: 'SUCCESS', lease: null },
    subjectKey: `${repo}#${prNumber}`, observedAt: '2026-01-01T00:00:00.000Z',
    candidate: { headSha, prState: 'open', mergeable: 'MERGEABLE' }, autonomousMergeExecutionEnabled: true,
  });
  assert.equal(cappedHead.decision.action, 'hammer');
  assert.equal(cappedHead.decision.actor, 'hammer');
  assert.equal(cappedHead.decision.reason, 'review-ceiling');
  const exactHead = await resolveClosureNextAction({
    input: { ...closureInput, reviewCeilingReached: false, attested: true,
      closerAuthoredStale, checks: 'SUCCESS', lease: null },
    subjectKey: `${repo}#${prNumber}`, observedAt: '2026-01-01T00:00:00.000Z',
    candidate: { headSha, prState: 'open', mergeable: 'MERGEABLE' }, autonomousMergeExecutionEnabled: true,
  });
  assert.equal(exactHead.decision.action, 'review');
  assert.equal(exactHead.decision.reason, 'exact-head-review');


  // HAMATTEST-03: an admitted review executes before the closure wait return.
  const { resolveMergeAgentCoexistenceForWatcher } = await import('../../src/ama-closure-orchestration.mjs');
  for (const decision of ['rereview-exact-head', 'not-eligible']) {
    let hammerLive = true, ownershipUncertain = false, reviewRequests = 0;
    const terminalReviewTick = () => resolveMergeAgentCoexistenceForWatcher({
      rootDir: join(rootDir, 'terminal-review', decision), repoPath: repo, prNumber, currentRevisionRef: headSha,
      candidate: { headSha, prState: 'open' }, labelNames: [], logger: quiet,
      reviewStateRow: { review_status: 'posted', reviewer_head_sha: base },
      maybeDispatchAmaClosureForImpl: async () => ({ amaEnabled: true, dispatched: false,
        reason: 'not-eligible', closerAuthoredStale: { ...closerAuthoredStale, decision,
          reasons: ['verdict-not-settled-success', 'blocking-findings-unknown'] },
        selectedClosureOwner: { owner: 'review', reason: 'exact-head-review' },
        nextAction: exactHead.decision,
        closureOwner: { owner: 'wait', reason: 'required-checks-pending' },
        boundedWait: { exhausted: false, reason: 'required-checks-pending' } }),
      orphanOptions: { hasOwnerImpl: async () => ({ owned: hammerLive, uncertain: ownershipUncertain }), pageImpl: refuse,
        requestRereviewImpl: async () => { reviewRequests++; return { triggered: true }; } },
    });
    assert.equal((await terminalReviewTick()).amaClosureResult.closureOwner.owner, 'wait');
    assert.equal(reviewRequests, 0);
    hammerLive = false;
    ownershipUncertain = true;
    assert.equal((await terminalReviewTick()).amaClosureResult.closureOwner.owner, 'wait');
    assert.equal(reviewRequests, 0);
    ownershipUncertain = false;
    assert.equal((await terminalReviewTick()).amaClosureResult.closureOwner.owner, 'review');
    await terminalReviewTick();
    assert.equal(reviewRequests, 1);
  }
  const { acquireMergeLease, acquireDaemonMergeLease, releaseMergeLease, releaseMergeLeaseForRetryableAbort, readMergeLeaseHistory, upsertMergeLeaseWaiter, readMergeLeaseWaiters, withDaemonMergeReservation } = await import('../../src/ama/merge-lease.mjs');
  const atLeaseSecond = seconds => new Date(Date.now() + seconds * 1000).toISOString();
  const leaseArgs = { rootDir: join(rootDir, 'leasefair'), repo, base: 'main', now: atLeaseSecond(0),
    holderPid: process.pid, holderHost: 'synthetic-host', pidAliveFn: () => true };
  // LAC-2098: a dead acquiring child cannot inherit its live parent's lifetime.
  const cliLane = { ...leaseArgs, rootDir: join(rootDir, 'abandoned-cli') };
  const deadPid = process.pid + 1; // Synthetic probe below; never inspect/kill it.
  upsertMergeLeaseWaiter({ ...cliLane, pr: 10, head: 'canceled',
    waiterId: 'canceled-cli', acquisitionPid: deadPid, effectiveDeadlineSeconds: 124558 });
  const nextCli = acquireMergeLease({ ...cliLane, holderPr: 11, holderHead: 'next',
    waiterId: 'live-cli', acquisitionPid: process.pid, registerWaiter: true,
    pidAliveFn: pid => pid !== deadPid });
  assert.equal(nextCli.acquired, true);
  assert.equal(nextCli.prunedWaiters[0].acquisitionPid, deadPid);
  assert.equal(nextCli.lease.holderPid, process.pid);
  assert.deepEqual(readMergeLeaseWaiters(cliLane.rootDir, cliLane), []);
  assert.equal(releaseMergeLease({ rootDir: cliLane.rootDir, ...nextCli.lease }).released, true);
  const holder = acquireMergeLease({ ...leaseArgs, holderPr: 1, holderHead: 'closer' });
  assert.equal(holder.acquired, true);
  const closerRequest = { ...leaseArgs, holderPr: 2, holderHead: 'next-closer', registerWaiter: true, waiterId: 'next-closer' };
  assert.equal(acquireMergeLease(closerRequest).acquired, false);
  const daemonRequest = { ...leaseArgs, holderPr: 3, holderHead: 'daemon' };
  const deferred = acquireDaemonMergeLease(daemonRequest);
  assert.equal(deferred.acquired, false);
  assert.equal(deferred.queuePosition, 2);
  assert.equal(deferred.existingLease.leaseId, holder.lease.leaseId);
  // LEASEFAIR-04: the reservation survives a full watcher interval and release
  // requests exactly the reserved PR/head through the existing wake path.
  const leaseWakes = [];
  assert.equal(releaseMergeLease({ rootDir: leaseArgs.rootDir, ...holder.lease,
    now: atLeaseSecond(200), merged: true, requestWatcherWakeImpl: wake => leaseWakes.push(wake) }).released, true);
  assert.equal(leaseWakes.length, 0, 'earlier closer is first');
  closerRequest.now = atLeaseSecond(200);
  const firstCloser = acquireMergeLease(closerRequest);
  assert.equal(firstCloser.acquired, true);
  assert.equal(releaseMergeLease({ rootDir: leaseArgs.rootDir, ...firstCloser.lease,
    now: atLeaseSecond(201), merged: true, requestWatcherWakeImpl: wake => leaseWakes.push(wake) }).released, true);
  assert.equal(leaseWakes.length, 1);
  assert.equal(leaseWakes[0].prNumber, daemonRequest.holderPr);
  assert.equal(leaseWakes[0].headSha, daemonRequest.holderHead);
  closerRequest.now = atLeaseSecond(299);
  assert.equal(acquireMergeLease(closerRequest).acquired, false);
  daemonRequest.now = atLeaseSecond(300);
  const served = acquireDaemonMergeLease(daemonRequest);
  assert.equal(served.acquired, true);
  assert.equal(releaseMergeLease({ rootDir: leaseArgs.rootDir, ...served.lease, now: atLeaseSecond(300), merged: true }).released, true);
  // LEASEFAIR-02: after FIFO service, the closer retry owns the lane
  // throughout its one synthetic CI wait; a new daemon cannot overtake it.
  closerRequest.now = atLeaseSecond(301);
  const retry = acquireMergeLease(closerRequest);
  assert.equal(retry.acquired, true);
  await Promise.resolve();
  daemonRequest.now = atLeaseSecond(302);
  const duringRetry = acquireDaemonMergeLease(daemonRequest);
  assert.equal(duringRetry.acquired, false);
  assert.equal(duringRetry.existingLease.leaseId, retry.lease.leaseId);
  assert.equal(releaseMergeLease({ rootDir: leaseArgs.rootDir, ...retry.lease, now: atLeaseSecond(303), merged: true }).released, true);
  daemonRequest.now = atLeaseSecond(304);
  const afterRetry = acquireDaemonMergeLease(daemonRequest);
  assert.equal(afterRetry.acquired, true);
  assert.equal(releaseMergeLease({ rootDir: leaseArgs.rootDir, ...afterRetry.lease, now: atLeaseSecond(305), merged: true }).released, true);
  const leaseHistory = readMergeLeaseHistory(leaseArgs.rootDir, leaseArgs);
  assert.deepEqual(leaseHistory.map(row => row.event), ['grant', 'release', 'grant', 'release', 'grant', 'release', 'grant', 'release', 'grant', 'release']);
  assert.equal(leaseHistory.find(row => row.leaseId === retry.lease.leaseId).holderRole, 'closer');
  assert.equal(leaseHistory.find(row => row.leaseId === served.lease.leaseId).holderRole, 'daemon');
  // Planned yields and transient aborts must not turn into same-head parking.
  for (const kind of ['yield', 'retryable-abort']) {
    const lane = { ...leaseArgs, rootDir: join(rootDir, `nonfailure-${kind}`), holderPr: 4, holderHead: kind };
    for (let i = 0; i < 6; i++) {
      const now = atLeaseSecond(i * 300);
      const held = acquireMergeLease({ ...lane, now });
      assert.equal(held.acquired, true);
      const result = kind === 'yield'
        ? releaseMergeLease({ rootDir: lane.rootDir, ...held.lease, now, yielded: true, reason: 'required-checks-wait' })
        : releaseMergeLeaseForRetryableAbort({ rootDir: lane.rootDir, ...held.lease, now, retryableAbortReason: 'github-gate-read-failed' });
      assert.equal(result.released, true);
      assert.equal(result.retry.parkedReason, null);
      assert.equal(result.retry.consecutiveNoMergeReleases, 0);
    }
    const held = acquireMergeLease({ ...lane, now: atLeaseSecond(1800) });
    assert.equal(held.acquired, true);
    assert.equal(releaseMergeLease({ rootDir: lane.rootDir, ...held.lease, now: atLeaseSecond(1800), merged: true }).released, true);
  }
  const { exerciseDaemonWaiterLifecycle } = await import('./daemon-waiter-lifecycle.mjs');
  await exerciseDaemonWaiterLifecycle(join(rootDir, 'abandoned-daemon'), 'hold', { sibling: true });
  for (const change of ['hold-base-ref', 'hold-base-branch']) {
    await exerciseDaemonWaiterLifecycle(join(rootDir, change), change);
  }
  for (const exit of ['terminal', 'closed', 'stacked', 'error', 'contended']) {
    await exerciseDaemonWaiterLifecycle(join(rootDir, `detached-daemon-${exit}`), `deadline-${exit}`);
  }
  {
    const lane = { ...leaseArgs, rootDir: join(rootDir, 'timed-out-daemon') };
    const holder = acquireMergeLease({ ...lane, holderPr: 1, holderHead: 'holder' });
    assert.equal(holder.acquired, true);
    const controller = new AbortController();
    await withDaemonMergeReservation({ ...lane, pr: 2, head: 'open-head', signal: controller.signal },
      async onWaiterRegistered => {
        const result = acquireDaemonMergeLease({ ...lane, holderPr: 2, holderHead: 'open-head', onWaiterRegistered });
        assert.equal(result.acquired, false);
        assert.deepEqual(readMergeLeaseWaiters(lane.rootDir, lane), [result.waiter]);
        controller.abort();
        assert.deepEqual(readMergeLeaseWaiters(lane.rootDir, lane), []);
        return { reason: 'lease-contended' };
      });
    assert.equal(releaseMergeLease({ ...lane, ...holder.lease, merged: true }).released, true);
    assert.equal(acquireMergeLease({ ...lane, holderPr: 3, holderHead: 'next-closer' }).acquired, true);
  }
  const { exerciseValidatedCloserQueue } = await import('./validated-closer-queue.mjs');
  const validatedQueue = exerciseValidatedCloserQueue(join(rootDir, 'validated-closer-queue'));
  const review = await createFixtureStubReviewerRuntimeAdapter({ rootDir, reviewerBodies: [cleanBody] }).spawnReviewer({ sessionUuid: 'synthetic-review' });
  assert.equal(review.reviewBody, cleanBody); assert.equal(readReviewerRunRecord(rootDir, 'synthetic-review').state, 'completed');
  await tick(); assert.equal(store.merged, true);
  assert.equal(git('ls-remote', 'origin', 'refs/heads/main').split(/\s/)[0], headSha);
  const { journalReviewerTokenLease, readReviewerTokenLeases, reconcileReviewerTokenLeases } = await import('../../src/reviewer-token-leases.mjs');
  journalReviewerTokenLease(rootDir, 'lease-smoke', 'codex-reviewer');
  let alive = true, failRelease = true;
  const leaseOps = [];
  const leaseSweep = () => reconcileReviewerTokenLeases({ rootDir, rows: [], readRecord: () => null,
    now: new Date(Date.now() + 120_000), log: quiet,
    probeAlive: () => alive, findProcess: () => alive ? { found: true, pgid: 9001 } : { found: false },
    ownerImpl: async value => { assert.equal(value.operation, 'recover'); return { ok: true,
      lease: { account_id: 'synthetic', lease_id: 'synthetic', generation: 1 } }; },
    updateLease: async (_, operation) => {
      leaseOps.push(operation);
      if (operation === 'release' && failRelease) throw new Error('synthetic fence failure');
    },
  });
  await leaseSweep(); // Recovers a receipt lost before stdout, renews a live run.
  alive = false;
  await leaseSweep();
  assert.equal(readReviewerTokenLeases(rootDir).length, 1, 'failed release stays retryable');
  failRelease = false;
  await leaseSweep();
  assert.equal(readReviewerTokenLeases(rootDir).length, 0);
  assert.deepEqual(leaseOps, ['renew', 'release', 'release']);
  const { createAgyReviewerIdentityPool } = await import('../../src/agy-reviewer-identities.mjs');
  let cleanupBlocked = false, survivorRunning = false;
  let cleanupGate = null;
  let probeGate = null, recoveryProbeCalls = 0;
  const cleanupEntered = Promise.withResolvers();
  const makeHolderPool = () => createAgyReviewerIdentityPool({
    env: {}, runStateRootDir: rootDir, log: quiet, leaseWaitMs: 0, hqOwner: 'fixture-owner',
    resolveRuntime: () => 'antigravity', resolveModel: () => 'synthetic-model',
    loadTokenPools: () => ({}), loadIdentities: () => ['fixture-login-a', 'fixture-login-b'],
    referenceSettings: () => [], readBootstrapRecordImpl: () => null,
    readQuotaCooldownImpl: () => null,
    listUserProcessesImpl: async () => ({ ok: true, processes: survivorRunning
      ? [{ pid: 4242, pgid: 4242, comm: 'agy' }] : [] }),
    deliverAlertImpl: async () => { throw new Error('unexpected holder alert'); },
    runPinnedImpl: async ({ args }) => {
      if (args[0] === 'cleanup' && cleanupGate) { cleanupEntered.resolve(); await cleanupGate.promise; }
      if (args[0] === 'probe') { recoveryProbeCalls++; if (probeGate) await probeGate.promise; }
      return { code: cleanupBlocked && args[0] === 'cleanup' ? 75 : 0, stdout: args[0] === 'status'
        ? 'keychain.exists=yes\nkeychain.item=readable\nsettings.valid=yes\n' : args[0] === 'probe' ? 'probe.ok=yes\n' : '' };
    },
  });
  const holders = makeHolderPool(), independent = makeHolderPool();
  const first = await holders.acquire(), second = await holders.acquire();
  assert.equal(first.identity, 'gemini-reviewer'); assert.equal(second.identity, first.identity);
  assert.notEqual(first.user, second.user);
  assert.equal(await independent.acquire(), null);
  cleanupBlocked = true;
  await holders.release(first);
  const holderRecord = () => JSON.parse(readFileSync(join(rootDir, 'data', 'agy-holder-leases', `${first.user}.json`)));
  assert.equal(holderRecord().lease.generation, first.generation);
  assert.equal(await independent.acquire(), null);
  cleanupBlocked = false; survivorRunning = true;
  await holders.refreshReadiness();
  assert.equal(holderRecord().lease.generation, first.generation);
  assert.equal(await independent.acquire(), null);
  survivorRunning = false;
  await holders.refreshReadiness();
  assert.equal(holderRecord().lease, null);
  cleanupGate = Promise.withResolvers();
  const releasing = holders.release(second);
  await cleanupEntered.promise;
  try {
    assert.equal(holders.snapshot().find(row => row.user === second.user).leased, true);
    await holders.refreshReadiness();
    assert.deepEqual(holders.snapshot().find(row => row.user === second.user).reasons, []);
    assert.equal(holders.projection().tokens.find(row => row.holderRef === second.user).free, 0);
  } finally { cleanupGate.resolve(); await releasing; cleanupGate = null; }
  writeReviewerRunRecord(rootDir, { sessionUuid: 'pre-spawn-failure', state: 'failed', pgid: null,
    subjectContext: { agyHolderLease: { user: first.user, reviewId: 'never-spawned' } } });
  assert.equal(await independent.refreshReadiness(), 2);
  const failedLease = await holders.acquire();
  probeGate = Promise.withResolvers();
  try {
    await holders.release(failedLease, { failed: true });
    assert.equal(holders.projection().tokens.find(row => row.holderRef === failedLease.user).free, 0);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(recoveryProbeCalls, 1, 'failed release starts recovery without another readiness pass');
  } finally { probeGate.resolve(); await holders.settleProbes(); probeGate = null; }
  assert.equal(holders.readyCount(), 2);
  evidence = { merged: true, unsignedSyntheticHead: true, remoteHeadMatches: true, validatedQueue,
    sharedRereviewOwnership: true, carriedCleanOwnership: true, staleDecisionRefused: true,
    leaseRecoveryRetried: true, canonicalGeminiIdentity: first.identity, distinctHolders: 2, thirdHolderLeaseRefused: true,
    durableCleanupAndDrainFence: true, releaseReceiptRetained: true, terminalWithoutPgidReadmitted: true,
    immediateFailedReviewRecovery: true };
} else if (scenario === 'handoff') {
  const { recoverEndedRemediationRound } = await import('../../src/remediation-ended-round-recovery.mjs');
  const { markFollowUpJobStopped } = await import('../../src/follow-up-jobs.mjs');
  const endedRoot = join(rootDir, 'ended-round'), endedHead = 'e'.repeat(40);
  const endedBody = '## Blocking issues\n- Synthetic incorrect result\n\n## Non-blocking issues\n- None.\n\n## Verdict\nRequest changes';
  const endedJob = buildFollowUpJob({ repo: 'fixture/ended', prNumber: 42, revisionRef: endedHead,
    branch: 'topic', baseBranch: 'main', reviewerModel: 'codex', reviewBody: endedBody,
    reviewPostedAt: '2026-01-01T00:00:00.000Z' });
  const endedPath = join(endedRoot, 'data/follow-up-jobs/stopped', `${endedJob.jobId}.json`);
  writeFollowUpJob(endedPath, { ...endedJob, status: 'stopped', stoppedAt: endedJob.createdAt,
    remediationWorker: { state: 'completed' },
    remediationPlan: { ...endedJob.remediationPlan, currentRound: 1, maxRounds: 2,
      rounds: [{ round: 1, state: 'stopped' }], stop: { code: 'committed-unpublished' } } });
  const recoveredRound = await recoverEndedRemediationRound({ rootDir: endedRoot, repo: endedJob.repo,
    prNumber: 42, headSha: endedHead, now: '2026-01-01T00:10:00.000Z' });
  assert.equal(recoveredRound.recreated, true);
  const recoveredJob = readFollowUpJob(recoveredRound.jobPath);
  assert.equal(recoveredJob.remediationPlan.currentRound, 1);
  assert.equal(recoveredJob.remediationPlan.maxRounds, 2);
  assert.equal(recoveredJob.remediationPlan.nextAction.operatorOverride, false);
  writeFollowUpJob(recoveredRound.jobPath, { ...recoveredJob,
    remediationPlan: { ...recoveredJob.remediationPlan, currentRound: 2 } });
  const spentRound = markFollowUpJobStopped({ rootDir: endedRoot, jobPath: recoveredRound.jobPath,
    stopCode: 'committed-unpublished', stopReason: 'synthetic ended round',
    commentDeliveryExemption: 'interrupted-without-reconciled-reply' });
  const spentSnapshot = deriveNextActionSnapshot({ subjectKey: 'fixture/ended#42', head: endedHead,
    observations: { pr: { state: 'OPEN', headSha: endedHead, mergeable: 'MERGEABLE' },
      reviews: { headSha: endedHead, verdict: 'request-changes', blockingFindingState: 'known',
        blockingFindingCount: 1, nonBlockingFindingState: 'known', nonBlockingFindingCount: 0 },
      remediation: { roundsLeft: true, job: spentRound.job }, checks: { conclusion: 'SUCCESS' },
      leases: { closer: null }, launches: { closer: null }, controls: {}, progress: {},
      policy: { strictMode: true, autonomousMergeExecutionEnabled: true } } });
  assert.equal(nextAction(spentSnapshot).action, 'hammer');
  const { writeAmaAuditEntry } = await import('../../src/ama/audit.mjs');
  const { reconcileHammerResumes, readHammerResumes, settleHammerResume } = await import('../../src/ama/hammer-resume.mjs');
  const resumeIdentity = { hqRoot: rootDir, repo: 'fixture/resume', prNumber: 17, headSha: 'a'.repeat(40) };
  writeAmaAuditEntry({ ...resumeIdentity, attempt: { outcome: 'deferred', reason: 'required-checks-pending',
    resumeOwed: true, resumeHead: resumeIdentity.headSha } });
  for (const conclusion of ['PENDING', 'SUCCESS']) {
    const resume = reconcileHammerResumes({ ...resumeIdentity, prState: 'OPEN', checks: conclusion });
    const decision = matrixPair({ progress: { hammerResume: resume }, checks: { conclusion } }).decision;
    assert.equal(decision.action, conclusion === 'PENDING' ? 'wait-for-CI' : 'hammer');
    if (conclusion === 'SUCCESS') {
      assert.equal(decision.reason, 'required-checks-resume');
      for (let i = 0; i < 2; i++) settleHammerResume({ ...resumeIdentity, resume, reason: 'dispatched' });
    }
  }
  assert.deepEqual(readHammerResumes(resumeIdentity), []);

  const terminalHead = 'a'.repeat(40), reviewedHead = 'b'.repeat(40);
  const terminalOptions = {
    reviews: { headSha: reviewedHead, verdict: 'request changes', blockingFindingState: 'known',
      blockingFindingCount: 1, nonBlockingFindingState: 'known', nonBlockingFindingCount: 0 },
    launches: { closer: { headSha: terminalHead, row: { status: 'succeeded' }, outcome: 'no-merge', retryable: true } },
    progress: { terminalReview: { validated: true, headSha: terminalHead, reviewedHeadSha: reviewedHead } },
  };
  for (const [conclusion, action] of [['PENDING', 'wait-for-CI'], ['FAILURE', 'hammer'], ['SUCCESS', 'daemon-merge']]) {
    assert.equal(matrixPair({ ...terminalOptions, checks: { conclusion } }).decision.action, action);
  }
  assert.equal(matrixPair({ ...terminalOptions, progress: { terminalReview: {
    validated: true, headSha: 'c'.repeat(40), reviewedHeadSha: reviewedHead } } }).decision.reason, 'retry-no-merge');
  // OWNERUNREADABLE-01: expired recovery cannot strand a certified head when
  // terminal launch/retry evidence is readable. An outage still fences it.
  const recovery = deriveNextActionSnapshot({ base: { ...matrixPair({ ...terminalOptions,
    leases: { closer: { status: 'terminal', lrqId: 'synthetic-recovery', headSha: terminalHead } },
    launches: { closer: { ...terminalOptions.launches.closer, launchRequestId: 'synthetic-recovery', retryChain: [] } },
  }).snapshot, observedAt: '2026-01-01T00:05:00.000Z' } });
  assert.equal(nextAction(recovery).actor, 'hammer');
  assert.equal(nextAction(recovery).queue.intent, 'dispatch');
  const unreadableRecovery = deriveNextActionSnapshot({ base: recovery, observations: { launches: { closer: {
    ...recovery.observations.launches.value.closer, retryChainUnreadable: true,
  } } } });
  assert.equal(nextAction(unreadableRecovery).reason, 'ownership-unreadable');
  assert.equal(nextAction(unreadableRecovery).queue.intent, 'reconcile');
  // OWNERUNREADABLE-02: snapshot-only recovery resolves references before R04.
  const { resolveSharedNextAction } = await import('../../src/pr-next-action-shadow.mjs');
  const placeholder = deriveNextActionSnapshot({ base: recovery, observations: {
    launches: { state: 'complete', provenance: { sourceRef: 'closer-lease' }, value: { closer: {
      headSha: terminalHead, launchRequestId: 'synthetic-recovery', retryChainUnreadable: true,
      retryChainReadState: 'unresolved',
    } } },
  } });
  assert.ok(nextAction(placeholder).evidenceRefs.includes('launch:retry-chain-unresolved'));
  const originalLookup = dispatchReadTransport.lookup;
  try {
    dispatchReadTransport.lookup = async () => ({ schema_version: 1, status: 'found', complete: true,
      roots: ['synthetic-recovery'], items: [{ launch_request_id: 'synthetic-recovery', status: 'succeeded' }], retry_edges: [] });
    const resolved = await resolveSharedNextAction({ snapshot: placeholder, rootDir });
    assert.equal(resolved.decision.row, 'R08-retry');
    assert.equal(resolved.decision.queue.intent, 'dispatch');
  } finally { dispatchReadTransport.lookup = originalLookup; }
  // RECOVERYDEADLINE-01: non-R04 recovery uses the same deadline, lease and
  // durable per-transition page receipt, including after repeated wakes.
  const { recoverOrphan } = await import('../../src/ama/orphan-watchdog.mjs');
  const deadlineRoot = join(rootDir, 'recovery-deadline');
  const deadlineSnapshot = deriveNextActionSnapshot({ base: recovery, observations: {
    leases: { closer: null }, launches: { closer: null },
    progress: { mergeReceipt: { merged: true, headSha: terminalHead, path: 'hammer' } },
  } });
  const deadlineReceipt = nextAction(deadlineSnapshot);
  assert.equal(deadlineReceipt.row, 'R06-merge-receipt');
  assert.equal(deadlineReceipt.actor, 'hammer');
  let deadlineLaunches = 0, deadlinePages = 0;
  const deadlineArgs = { rootDir: deadlineRoot, repo: 'example/recovery', prNumber: 7,
    headSha: terminalHead, candidate: { prState: 'OPEN' }, now: deadlineSnapshot.observedAt,
    logger: { log() {}, info() {}, warn() {} },
    dispatchHammer: async () => {
      assert.equal(acquireAmaCloserLease({ rootDir: deadlineRoot, repo: 'example/recovery', prNumber: 7,
        headSha: terminalHead, watcherPid: process.pid, now: deadlineSnapshot.observedAt }).acquired, true);
      deadlineLaunches++;
      return { dispatched: true };
    }, pageImpl: async () => { deadlinePages++; return { queued: true }; } };
  for (let wake = 0; wake < 2; wake++) await recoverOrphan({ ...deadlineArgs,
    result: { amaEnabled: true, nextAction: deadlineReceipt } });
  assert.deepEqual([deadlineLaunches, deadlinePages], [1, 0]);
  const gateFailure = nextAction(deriveNextActionSnapshot({ base: deadlineSnapshot, observations: {
    progress: { primaryChange: { ok: false, headSha: terminalHead, reason: 'history-read-failed' } },
  } }));
  for (let wake = 0; wake < 2; wake++) await recoverOrphan({ ...deadlineArgs,
    hasOwnerImpl: async () => ({ owned: false }),
    result: { amaEnabled: true, recoveryWait: true, nextAction: gateFailure } });
  assert.deepEqual([deadlineLaunches, deadlinePages], [1, 1]);
  for (const [name, observations, action, actor] of actionCases) {
    const shared = matrixPair(observations);
    assert.deepEqual([shared.decision.action, shared.decision.actor], [action, actor], name);
    assert.equal(closureOwnerFromDecision(shared.decision).actor, actor);
    assert.equal(classifyRescue({ sharedNextAction: shared }).closureOwner.decisionKey, shared.decision.decisionKey);
    assert.equal(closeoutRereview(shared).nextAction, shared.decision);
  }

  const { recordHammerEarlyFailure } = await import('../../src/ama/hammer-terminal-audit.mjs');
  const { readAmaAuditEntry } = await import('../../src/ama/audit.mjs');
  const { classifySucceededHammerOutcome } = await import('../../src/ama/hammer-outcome-truth.mjs');
  const auditRoot = join(rootDir, 'early-failure-audit');
  recordHammerEarlyFailure('head-changed', { env: {
    HAM_HQ_ROOT: auditRoot, HAM_REPO: 'owner/repo', HAM_PR_NUMBER: '42',
    HAM_TARGET_REMEDIATION_SHA: 'a'.repeat(40), HQ_LAUNCH_REQUEST_ID: 'lrq_synthetic',
  } });
  const earlyAudit = readAmaAuditEntry(auditRoot, 'owner/repo', 42, 'a'.repeat(40));
  assert.equal(earlyAudit.status, 'failed-without-merge');
  assert.equal(earlyAudit.attempts[0].launchRequestId, 'lrq_synthetic');
  assert.equal(earlyAudit.attempts[0].reason, 'head-changed');
  assert.equal(classifySucceededHammerOutcome({ livePrState: 'OPEN' }).failure, 'no_work_done');
  // REMEDBRANCH-01: unresolved creation cannot hand a branchless job to a worker.
  const branchRoot = join(rootDir, 'branch-contract');
  const blocked = createFollowUpJob({ rootDir: branchRoot, repo, prNumber,
    reviewerModel: 'gemini', builderTag: 'codex', reviewBody: '## Verdict\nRequest changes',
    readPRHeadImpl: () => ({ branch: null }) });
  assert.equal(blocked.job.branchResolution.reason, 'branch-unresolved');
  assert.equal(claimNextFollowUpJob({ rootDir: branchRoot,
    claimedAt: blocked.job.branchResolution.retryAfter, readPRHeadImpl: () => ({ branch: null }) }), null);
  const branchHeld = readFollowUpJob(blocked.jobPath);
  assert.equal(branchHeld.remediationPlan.currentRound, 0);
  const branchReady = claimNextFollowUpJob({ rootDir: branchRoot,
    claimedAt: branchHeld.branchResolution.retryAfter, readPRHeadImpl: () => ({ branch: 'fixture/head' }) });
  assert.equal(branchReady.job.branch, 'fixture/head');

  const exhaustedRoot = join(rootDir, 'exhausted-branch-contract');
  const unresolved = createFollowUpJob({ rootDir: exhaustedRoot, repo, prNumber,
    reviewerModel: 'gemini', reviewBody: '## Verdict\nRequest changes',
    readPRHeadImpl: () => ({ branch: null }) });
  claimNextFollowUpJob({ rootDir: exhaustedRoot,
    claimedAt: unresolved.job.branchResolution.retryAfter, readPRHeadImpl: () => ({ branch: null }) });
  const retried = readFollowUpJob(unresolved.jobPath);
  const exhausted = claimNextFollowUpJob({ rootDir: exhaustedRoot, returnStopped: true,
    claimedAt: retried.branchResolution.retryAfter, readPRHeadImpl: () => ({ branch: null }) });
  assert.equal(exhausted.job.remediationPlan.stop.code, 'branch-unresolved');
  assert.equal(exhausted.job.branchResolution.attempts, 3);
  assert.equal(exhausted.job.remediationPlan.currentRound, 0);
  assert.equal(claimNextFollowUpJob({ rootDir: exhaustedRoot, claimedAt: '2099-01-01T00:00:00Z',
    readPRHeadImpl: refuse }), null);

  const cleanRoot = join(rootDir, 'clean-branch-contract');
  const clean = createFollowUpJob({ rootDir: cleanRoot, repo, prNumber,
    reviewerModel: 'gemini', reviewBody: cleanBody, readPRHeadImpl: refuse });
  assert.equal(clean.job.branchResolution?.state, undefined);
  // Previously persisted clean jobs may still carry a future branch hold.
  const cleanHeld = { ...clean.job, branchResolution: { state: 'blocked', reason: 'branch-unresolved',
    retryAfter: '2099-01-01T00:00:00Z' } };
  writeFollowUpJob(clean.jobPath, cleanHeld);
  const { pickAdversarialGateStatus } = await import('../../src/adversarial-gate-status.mjs');
  const publishedGate = pickAdversarialGateStatus({ headSha,
    reviewRow: { review_status: 'posted', pr_state: 'open' },
    latestJob: { jobId: 'published-smoke', status: 'stopped',
      remediationPlan: { stop: { code: 'committed-unpublished' } }, unpublishedWork: { commitSha: headSha } } });
  assert.equal(publishedGate.reason, 'remediation-published-awaiting-review');
  assert.equal(publishedGate.state, 'pending');
  assert.equal(pickAdversarialGateStatus({ repo, prNumber,
    reviewRow: { review_status: 'posted', pr_state: 'open' }, latestJob: cleanHeld }).reason, 'review-settled');
  const settled = claimNextFollowUpJob({ rootDir: cleanRoot, returnStopped: true, readPRHeadImpl: refuse });
  assert.equal(settled.job.remediationPlan.stop.code, 'no-remediation-required');
  assert.equal(settled.job.remediationPlan.currentRound, 0);
  const { findCommittedUnpublishedWork } = await import('../../src/remediation-unpublished.mjs');
  assert.equal(await findCommittedUnpublishedWork({ job: { jobId: 'unchanged-smoke', revisionRef: headSha },
    workspaceDir: gitDir, reply: { summary: `Publisher failed while inspecting upstream commit ${base}.` },
    execFileImpl: async (command, args, options) => ({ stdout: execFileSync(command, args, options) }) }), null);

  const { isReclaimableDispatchedAmaCloserLease: reclaimLease,
    AMA_CLOSER_UNKNOWN_LAUNCH_RECLAIM_AGE_MS: fallbackMs } = await import('../../src/ama/closer-lease.mjs');
  const leaseClock = Date.parse('2026-10-01T12:00:00Z');
  const agedLease = { status: 'dispatched', lrqId: 'synthetic-live',
    updatedAt: new Date(leaseClock - 45 * 60_000).toISOString() };
  assert.equal(reclaimLease(agedLease, { now: leaseClock,
    readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'running' } }) }), false);
  assert.equal(reclaimLease(agedLease, { now: leaseClock,
    readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'failed' } }) }), true);
  assert.equal(reclaimLease({ ...agedLease, lrqId: null }, { now: leaseClock }), false);
  assert.equal(reclaimLease({ ...agedLease, lrqId: null,
    updatedAt: new Date(leaseClock - fallbackMs).toISOString() }, { now: leaseClock }), true);

  // Bootstrap fixture schema atomically; retain real production mutations below.
  const db = openReviewStateDb(rootDir); db.transaction(() => ensureReviewStateSchema(db))();
  // HAMVALIDORPHAN-01: queued automatic review returns to the same closure
  // wake policy, without treating the old verdict as current-head authority.
  {
    const { restoreHammerOwnedReview } = await import('../../src/closer-head-rereview-decline.mjs');
    const { deriveNextActionSnapshot, nextAction } = await import('../../src/pr-next-action.mjs');
    db.prepare(`INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,pr_state,review_status,
      revision_ref,rereview_requested_at,rereview_reason) VALUES ('example/orphan',4242,
      '2026-01-01','gemini','open','pending','hammer-head','2026-01-01','auto-refresh')`).run();
    const queued = db.prepare("SELECT * FROM reviewed_prs WHERE repo='example/orphan' AND pr_number=4242").get();
    assert.equal(restoreHammerOwnedReview({ db, repoPath: queued.repo, prNumber: 4242,
      reviewRow: queued, reviewedHeadSha: 'reviewed', headSha: 'hammer-head' }), true);
    const restored = db.prepare("SELECT * FROM reviewed_prs WHERE repo='example/orphan' AND pr_number=4242").get();
    assert.equal(restored.review_status, 'posted');
    assert.equal(restored.reviewer_head_sha, 'reviewed');
    const snapshot = deriveNextActionSnapshot({ subjectKey: 'example/orphan#4242', head: 'hammer-head',
      observedAt: '2026-01-01T00:00:00Z', observations: {
        pr: { state: 'OPEN', headSha: 'hammer-head', mergeable: 'MERGEABLE', labels: [] },
        reviews: { headSha: restored.reviewer_head_sha, verdict: 'approved' },
        launches: { closer: null }, leases: { closer: null }, checks: { conclusion: 'SUCCESS' },
        remediation: { roundsLeft: false }, policy: { autonomousMergeExecutionEnabled: true },
        progress: { hammerHead: { headSha: 'hammer-head', reason: 'hammer-validated-head' } },
      } });
    const decision = nextAction(snapshot);
    assert.equal(decision.action, 'hammer');
    assert.equal(decision.reason, 'hammer-owned-head');
  }

  db.prepare(`INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,review_status,revision_ref)
    VALUES (?,?,'2026-01-01','gemini','pending',?)`).run(repo, prNumber, headSha);
  const claim = () => prepareMarkAttemptStarted(db).run('2026-01-01', 'synthetic-claim', headSha,
    headSha, 600000, '2026-01-01T00:10:00Z', headSha, repo, prNumber);
  assert.equal(claim().changes, 1);
  assert.equal(requestReviewRereview({ db, rootDir, repo, prNumber, targetRevisionRef: headSha,
    reason: `system-orphan-head-review:${headSha}`, ownerlessRecovery: true }).reason, 'review-in-flight');
  const read = () => db.prepare('SELECT * FROM reviewed_prs WHERE repo=? AND pr_number=?').get(repo, prNumber);
  assert.equal(read().reviewer_session_uuid, 'synthetic-claim');
  assert.equal(read().reviewer_head_sha, headSha);
  assert.equal(prepareMarkPosted(db).run('2026-01-01', null, repo, prNumber, 'synthetic-claim', null).changes, 0);
  assert.equal(prepareReleaseUnsettledPostedReview(db).run(headSha, repo, prNumber, 'synthetic-claim').changes, 1);
  assert.equal(read().review_status, 'pending'); assert.equal(read().review_attempts, 0);
  assert.equal(claim().changes, 1);
  assert.equal(prepareMarkPosted(db).run('2026-01-01', headSha, repo, prNumber, 'synthetic-claim', headSha).changes, 1);
  assert.equal(read().review_status, 'posted'); assert.equal(read().reviewer_head_sha, headSha);
  db.prepare('UPDATE reviewed_prs SET reviewer_head_sha=NULL WHERE repo=? AND pr_number=?').run(repo, prNumber);
  const repair = () => requeuePostedReviewWithoutHead({ db, repo, prNumber, headSha, logger: quiet });
  assert.equal(repair(), true); assert.equal(repair(), false);
  assert.equal(read().review_attempts, 1); assert.equal(read().infra_auto_recover_attempts, 0);
  assert.equal(claim().changes, 1);
  assert.equal(prepareMarkPosted(db).run('2026-01-01', headSha, repo, prNumber, 'synthetic-claim', headSha).changes, 1);
  db.close();
  // LANEAUTO-01: routine final findings first get exactly one builder work
  // order. A terminal no-progress receipt then permits the existing fallback
  // exercised below. All GitHub reads remain synthetic boundaries.
  const { handoffFinalFixAll } = await import('../../src/ama/final-fix-all.mjs');
  let fixAll;
  await tick({ findings: true, closerImpl: refuse,
    handoffFinalFixAllImpl: args => handoffFinalFixAll({ ...args,
      execFileImpl: async (_command, argv) => ({ stdout: JSON.stringify(argv[0] === 'api' ? [[]] : {
        state: 'OPEN', headRefOid: headSha, headRefName: 'synthetic', baseRefName: 'main',
        title: '[codex] Synthetic builder change', reviews: [], comments: [],
      }) }),
      createJobImpl: input => (fixAll = createFollowUpJob(input)),
    }) });
  assert.equal(store.lastClosure.reason, 'final-fix-all-builder-remediation', JSON.stringify(store.warnings));
  assert.equal(store.lastClosure.nextAction.actor, 'remediator');
  assert.equal(fixAll.job.remediationPlan.maxRounds, 1);
  assert.equal(fixAll.job.finalRound, undefined);
  const { resolveRemediationRuntimeMode } = await import('../../src/remediation-dispatch-mode.mjs');
  const { createRemediationRuntime } = await import('../../src/follow-up-remediation.mjs');
  assert.equal(resolveRemediationRuntimeMode(fixAll.job,
    { healthRouter: { getMode: () => 'local' }, env: {} }), 'os');
  await assert.rejects(createRemediationRuntime().run({ mode: 'local', mesJob: fixAll.job }),
    /requires HQ launch custody/);
  const completedFixAll = join(rootDir, 'data', 'follow-up-jobs', 'completed', `${fixAll.job.jobId}.json`);
  mkdirSync(dirname(completedFixAll), { recursive: true });
  writeFollowUpJob(fixAll.jobPath, { ...fixAll.job, status: 'completed' });
  renameSync(fixAll.jobPath, completedFixAll);
  // A finding routes through the watcher/closure hub to the fake hammer boundary.
  let hammers = 0;
  await tick({ findings: true, closerImpl: async () => {
    assert.equal(acquireAmaCloserLease(identity()).acquired, true); hammers++;
    let isDraining = true;
    const closerArgs = {
      cfg: { enabled: true, workerClass: 'hammer', branchProtection: { required: false }, eligibility: { riskClasses: ['low'] } },
      reviewState: { verdict: 'comment-only', headSha, riskClass: 'low', reviewCycleExhausted: true, remediationPending: false,
        blockingFindingState: 'known', blockingFindingCount: 0, nonBlockingFindingState: 'known', nonBlockingFindingCount: 1 },
      prMetadata: { prNumber, headSha, isOpen: true, isDraft: false, mergeableState: 'MERGEABLE', labels: [],
        statusCheckRollup: [{ name: 'synthetic-ci', conclusion: 'SUCCESS' }], branchProtection: { requiredContexts: [] } },
      dispatchContext: { rootDir, repo, reviewedSha: headSha, riskClass: 'low', reviewedBy: 'synthetic-reviewer', reviewer: 'gemini',
        parentSession: 'synthetic-parent', hqPath: 'hq', hqRoot: join(rootDir, 'hq'), currentUser: userInfo().username, hqOwnerUser: userInfo().username,
        livePrProbeImpl: async () => ({ state: 'OPEN', headRefOid: headSha, headBranchExists: true, headRefName: 'synthetic' }) },
      readDispatchDrainStatusImpl: async () => ({ isDraining, epoch: 7 }),
      execFileImpl: async (_command, args) => { assert.ok(args.includes('dispatch'));
        if (isDraining) throw Object.assign(new Error('synthetic deploy'), { code: 6, stderr: '[hq] dispatch refused: drain in effect (epoch=7)' });
        return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${prNumber}`, dispatchId: 'synthetic-hammer', launchRequestId: 'synthetic-hammer' }) }; },
      readTemplateImpl: () => 'Synthetic hammer <<REVIEWED_SHA>> <<TARGET_REMEDIATION_SHA>> <<AMA_TRAILERS>>', writeFileImpl() {},
      resolveCloserDispatchHarnessImpl: async ({ workerClass }) => ({ workerClass, fellBack: false }),
      readBuildCompletionSignalForPrImpl: () => ({ ok: false }), readBuildCompletionProducerEvidenceImpl: () => ({ ok: false }), logger: quiet,
    };
    // CLOSERINTENT-01: explicit foreign output ends this attempt immediately.
    const foreignRoot = join(rootDir, 'foreign-receipt');
    let foreign = true;
    const foreignArgs = { ...closerArgs,
      dispatchContext: { ...closerArgs.dispatchContext, rootDir: foreignRoot,
        hqRoot: join(foreignRoot, 'hq'), closerTokenRollupPollDelaysMs: [] },
      readLaunchRequestStatusImpl: () => ({ ok: false }),
      execFileImpl: async () => ({ stdout: JSON.stringify({
        ticketRef: foreign ? `CONFLICT-REBASE-${prNumber}` : `AMA-PR-${prNumber}`,
        launchRequestId: foreign ? 'synthetic-foreign' : 'synthetic-own',
      }) }),
    };
    assert.equal((await maybeDispatchAmaCloser(foreignArgs)).reason, 'non-hammer-launch-not-adopted');
    const refused = readAmaCloserDispatchRecord(foreignRoot, identity());
    assert.equal(refused.state, 'no-dispatch');
    assert.equal(refused.retryCount, 0);
    assert.equal(refused.launchRequestId, null);
    assert.equal(readAmaCloserLease(foreignRoot, identity()).terminalOutcome, 'superseded');
    assert.equal(existsSync(refused.scratchDir), false);
    foreign = false;
    assert.equal((await maybeDispatchAmaCloser(foreignArgs)).dispatched, true);
    // TERMLEASE-01: terminal no-merge ownership ends without an ownerless delay.
    for (const outcome of ['superseded', 'failed-without-merge', 'deferred']) {
      const terminalRoot = join(rootDir, `terminal-lease-${outcome}`);
      const terminalIdentity = { rootDir: terminalRoot, repo, prNumber, headSha };
      acquireAmaCloserLease(terminalIdentity);
      updateAmaCloserLease({ ...terminalIdentity, status: 'dispatched', lrqId: 'synthetic-ended' });
      updateAmaCloserLease({ ...terminalIdentity, status: 'terminal', terminalOutcome: outcome });
      let launches = 0;
      const result = await maybeDispatchAmaCloser({ ...closerArgs,
        dispatchContext: { ...closerArgs.dispatchContext, rootDir: terminalRoot,
          hqRoot: join(terminalRoot, 'hq'), closerTokenRollupPollDelaysMs: [] },
        readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'succeeded' } }),
        execFileImpl: async (_cmd, args) => {
          assert.ok(args.includes('dispatch')); launches++;
          return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${prNumber}`, launchRequestId: 'synthetic-fresh' }) };
        },
      });
      assert.equal(result.dispatched, true, JSON.stringify(result));
      assert.equal(launches, 1);
      assert.equal(readAmaCloserLease(terminalRoot, terminalIdentity).lrqId, 'synthetic-fresh');
    }
    const normalLiveProbe = closerArgs.dispatchContext.livePrProbeImpl;
    let branchReadable = false;
    closerArgs.dispatchContext.livePrProbeImpl = () => __testables__.defaultAmaLivePrProbe({
      repo, prNumber, retryDelaysMs: [],
      execFileImpl: async (command, args) => {
        if (command === 'gh') return { stdout: JSON.stringify({ state: 'OPEN',
          headRefName: 'synthetic', headRefOid: headSha, headRepository: null, isCrossRepository: false }) };
        assert.equal(command, 'git');
        assert.deepEqual(args, ['ls-remote', '--exit-code', '--heads',
          'https://github.com/fixture/repo.git', 'refs/heads/synthetic']);
        if (!branchReadable) throw Object.assign(new Error('synthetic transport failure'), { code: 128 });
        return { stdout: `${headSha}\trefs/heads/synthetic\n` };
      },
    });
    const unknown = await maybeDispatchAmaCloser(closerArgs);
    assert.equal(unknown.reason, 'live-head-branch-unknown');
    assert.equal(unknown.recoveryWait, true);
    assert.equal(unknown.retryAfterMs, 30_000);
    assert.equal(readAmaCloserDispatchRecord(rootDir, identity()).state, 'dispatch-deferred-transient');
    assert.equal(readAmaCloserDispatchRecord(rootDir, identity()).retryCount, 0);
    assert.equal(readAmaCloserLease(identity()), null);
    const forkIdentity = { ...identity(), prNumber: prNumber + 90 };
    let forkProbes = 0;
    const forkArgs = { ...closerArgs,
      prMetadata: { ...closerArgs.prMetadata, prNumber: forkIdentity.prNumber },
      dispatchContext: { ...closerArgs.dispatchContext, dispatchedAt: '2026-01-01T00:00:00Z',
        livePrProbeImpl: () => __testables__.defaultAmaLivePrProbe({ repo, prNumber: forkIdentity.prNumber,
          execFileImpl: async command => {
            assert.equal(command, 'gh', 'an unidentified fork must not probe the base repository');
            forkProbes++;
            return { stdout: JSON.stringify({ state: 'OPEN', headRefOid: headSha,
              headRefName: 'synthetic', headRepository: null, isCrossRepository: true }) };
          } }),
      },
    };
    assert.equal((await maybeDispatchAmaCloser(forkArgs)).reason, 'live-head-branch-unknown');
    forkArgs.dispatchContext.dispatchedAt = '2026-01-01T06:00:00Z';
    const forkExpired = await maybeDispatchAmaCloser(forkArgs);
    assert.equal(forkExpired.reason, 'live-head-fork-unresolved');
    assert.equal(forkExpired.needsOperator, true);
    assert.equal(readAmaCloserDispatchRecord(rootDir, forkIdentity).state, 'no-dispatch');
    assert.equal(readAmaCloserDispatchRecord(rootDir, forkIdentity).retryCount, 0);
    assert.equal(readAmaCloserLease(forkIdentity), null);
    assert.equal((await maybeDispatchAmaCloser(forkArgs)).needsOperator, true);
    assert.equal(forkProbes, 2, 'operator inspection stops further same-head probes');
    branchReadable = true;
    const deferred = await maybeDispatchAmaCloser(closerArgs);
    closerArgs.dispatchContext.livePrProbeImpl = normalLiveProbe;
    assert.equal(deferred.reason, 'deferred-by-drain');
    assert.equal(readAmaCloserDispatchRecord(rootDir, identity()).drainEpoch, '7');
    const laneGate = createNoProgressLaneGate({ rootDir, hqRoot: join(rootDir, 'hq'), logger: quiet, readReviewRow: () => null });
    const handler = { repoPath: repo, prNumber, headSha };
    await laneGate.record(handler, { value: { amaClosureResult: deferred } });
    assert.equal(readNoProgressLane(rootDir, identity()), null);
    assert.equal((await maybeDispatchAmaCloser(closerArgs)).reason, 'deferred-by-drain');
    const drainRecord = readAmaCloserDispatchRecord(rootDir, identity());
    updateAmaCloserDispatchRecord(rootDir, identity(), () => ({ ...drainRecord,
      updatedAt: new Date(Date.now() - 300_001).toISOString() }));
    for (let i = 0; i < 6; i++) await laneGate.record(handler);
    assert.equal(readAmaCloserDispatchRecord(rootDir, identity()).state, 'no-dispatch');
    assert.equal(laneGate.evaluate(handler).run, false);
    // A completed final-round push still owes live CI/deadline observation
    // while its delivered review and no-progress fingerprint stay put.
    assert.equal(laneGate.evaluate({ ...handler, finalRoundCloserOwned: true }).run, true);
    updateAmaCloserDispatchRecord(rootDir, identity(), () => ({ ...drainRecord,
      state: 'dispatch-deferred-transient', updatedAt: new Date(Date.now() - 300_001).toISOString() }));
    assert.equal(laneGate.evaluate(handler).run, false);
    assert.equal(readAmaCloserDispatchRecord(rootDir, identity()).state, 'no-dispatch');
    updateAmaCloserDispatchRecord(rootDir, identity(), () => ({ ...drainRecord, updatedAt: new Date().toISOString() }));
    isDraining = false;
    assert.equal(laneGate.evaluate(handler).run, true);
    const result = await maybeDispatchAmaCloser(closerArgs);
    assert.equal(result.dispatched, true, JSON.stringify(result));
    assert.equal(readAmaCloserDispatchRecord(rootDir, identity()).state, 'dispatched');
    updateAmaCloserLease({ ...identity(), status: 'dispatched', lrqId: 'synthetic-hammer' });
    return result;
  } });
  assert.equal(hammers, 1); assert.equal(store.merged, false);
  const oldHead = headSha;
  writeFileSync(join(gitDir, 'fixture.txt'), 'synthetic remediated change\n'); git('add', 'fixture.txt'); git('commit', '-q', '-m', 'Synthetic hammer repair'); headSha = git('rev-parse', 'HEAD');

  const retry = await handoffHammerReview({ ...identity(),
    requestBoundedReviewImpl: () => assert.fail('hammer heads never request review'), logger: quiet });
  assert.equal(retry.outcome, 'hammer-retry-required');
  assert.equal(readAmaCloserLease(rootDir, identity()).terminalOutcome, 'failed-without-merge');
  // A fresh hammer assumes responsibility from the reviewed head. Exercise the
  // same range and predicate used by publication, then merge disposable Git.
  const range = await fetchHammerHeadRange({ reviewedHead: oldHead, currentHead: headSha,
    hammerBaseHead: oldHead, get: refuse });
  const body = `HAM-Base-Head: ${oldHead}\nHAM-Validated-Head: ${headSha}`;
  const primaryChange = { headSha, hasHammerCommits: false };
  const verdict = isEligibleForAmaClosure({ headSha: oldHead, verdict: 'comment-only', riskClass: 'low',
    remediationPending: false, blockingFindingState: 'known', blockingFindingCount: 0,
    nonBlockingFindingState: 'known', nonBlockingFindingCount: 1, nonBlockingFindingIdentities: ['cleanup'] },
  { headSha, isOpen: true, isDraft: false, mergeableState: 'MERGEABLE', labels: [],
    statusCheckRollup: [{ name: 'synthetic-ci', conclusion: 'SUCCESS' }] },
  { enabled: true, eligibility: { riskClasses: ['low'] }, branchProtection: { required: false } },
  { primaryChange, hamTerminalRemediation: { active: true, commit: { sha: headSha },
    auditComment: { body, findings: [{ title: 'Cleanup', blocking: false, addressed: true }] } },
    hamTerminalRemediationGroundTruth: { range, commit: { sha: headSha, changedFiles: ['fixture.txt'], primaryChange },
      auditComment: { body, author: 'hammer-worker' } } });
  assert.equal(verdict.eligible, true, JSON.stringify(verdict));
  git('checkout', '-q', 'main'); git('merge', '--ff-only', headSha); git('push', '-q', 'origin', 'main');
  store.merged = true;
  assert.notEqual(headSha, oldHead);
  assert.equal(git('ls-remote', 'origin', 'refs/heads/main').split(/\s/)[0], headSha);
  // A finished same-head hammer releases retry ownership and fleet capacity.
  const retrySubject = { ...identity(), prNumber: prNumber + 10 };
  const { requestEligibleHammerWake } = await import('../../src/hammer-wake.mjs');
  let wakes = 0, wakeShared;
  const wake = () => {
    const lease = readAmaCloserLease(rootDir, retrySubject);
    const record = readAmaCloserDispatchRecord(rootDir, retrySubject);
    const snapshot = deriveNextActionSnapshot({ subjectKey: 'subject-handoff', head: retrySubject.headSha,
      observedAt: new Date().toISOString(), observations: {
        pr: { headSha: retrySubject.headSha, state: 'OPEN', mergeable: 'MERGEABLE' },
        checks: { conclusion: 'SUCCESS' },
        reviews: { headSha: retrySubject.headSha, verdict: 'approved', blockingFindingState: 'known',
          blockingFindingCount: 0, nonBlockingFindingState: 'known', nonBlockingFindingCount: 0 },
        remediation: { roundsLeft: false }, leases: { closer: lease },
        launches: { closer: record ? { headSha: retrySubject.headSha, launchRequestId: record.launchRequestId,
          row: { status: record.terminalLaunchStatus || 'running' }, retryChain: [],
          outcome: record.terminalOutcome === 'failed-without-merge' ? 'no-merge' : null, retryable: true } : null },
        policy: { autonomousMergeExecutionEnabled: true },
      } });
    wakeShared = { snapshot, decision: nextAction(snapshot) };
    return requestEligibleHammerWake({ ...retrySubject, shared: wakeShared,
      requestWatcherWakeImpl: () => { wakes++; return { requested: true }; }, log: quiet });
  };
  assert.equal(wake().outcome, 'requested');
  acquireAmaCloserLease(retrySubject);
  updateAmaCloserLease({ ...retrySubject, status: 'dispatched', lrqId: 'synthetic-ended' });
  updateAmaCloserDispatchRecord(rootDir, retrySubject, () => ({ ...retrySubject,
    state: 'dispatched', launchRequestId: 'synthetic-ended', lastObservedStatus: 'starting' }));
  assert.equal(wake().outcome, 'skipped');
  assert.equal(wakeShared.decision.reason, 'live-owner');
  assert.equal(await reconcileAmaCloserLeaseAsync({ ...retrySubject,
    readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'succeeded' } }),
    readMergedSignalImpl: () => ({ ok: false }),
    readPullRequestStateImpl: () => ({ state: 'OPEN', headRefOid: headSha,
      autoMergeRequest: { enabledAt: new Date().toISOString() } }), logger: quiet,
  }), false);
  assert.equal(readAmaCloserLease(rootDir, retrySubject).status, 'dispatched');
  assert.equal(await reconcileAmaCloserLeaseAsync({ ...retrySubject,
    readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'succeeded' } }),
    readMergedSignalImpl: () => ({ ok: false }),
    now: new Date(Date.now() + 30 * 60_000).toISOString(),
    readPullRequestStateImpl: () => ({ state: 'OPEN', headRefOid: headSha,
      autoMergeRequest: { enabledAt: new Date().toISOString() } }), logger: quiet,
  }), true);
  assert.equal(readAmaCloserLease(rootDir, retrySubject).terminalOutcome, 'failed-without-merge');
  const active = await findActiveAmaCloserLaunches(rootDir, {
    readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'succeeded' } }), log: quiet,
  });
  assert.equal(active.some(row => row.launchRequestId === 'synthetic-ended'), false);
  const retryWake = wake();
  assert.equal(retryWake.outcome, 'requested'); assert.equal(wake().outcome, 'duplicate');
  assert.equal(wakes, 2);
  const retryWakeAudit = JSON.parse(readFileSync(retryWake.auditPath));
  const expiredWakeOptions = { ...retrySubject, shared: wakeShared,
    nowMs: Date.parse(retryWakeAudit.wakeDeadline.at) + 1,
    requestWatcherWakeImpl: () => { wakes++; return { requested: true }; }, log: quiet };
  const renewedWake = requestEligibleHammerWake(expiredWakeOptions);
  assert.equal(renewedWake.outcome, 'requested');
  assert.equal(requestEligibleHammerWake(expiredWakeOptions).outcome, 'duplicate');
  assert.equal(wakes, 3);
  assert.equal(JSON.parse(readFileSync(renewedWake.auditPath)).supersedes.reason, 'expired-without-acting-closer');
  const overdueNow = Date.parse(wakeShared.decision.deadline.at) + 60_000;
  const overdueOptions = { ...expiredWakeOptions, prNumber: prNumber + 11, nowMs: overdueNow };
  const overdueWake = requestEligibleHammerWake(overdueOptions);
  assert.equal(overdueWake.outcome, 'requested');
  assert.equal(requestEligibleHammerWake(overdueOptions).outcome, 'duplicate');
  assert.equal(Date.parse(JSON.parse(readFileSync(overdueWake.auditPath)).wakeDeadline.at),
    overdueNow + wakeShared.decision.deadline.budgetMs);
  let missingHeadAlerts = 0;
  for (let pass = 0; pass < 2; pass++) {
    const refused = await maybeDispatchAmaCloser({ cfg: { enabled: true },
      reviewState: { headSha: null, reviewCycleExhausted: true },
      prMetadata: { prNumber: prNumber + 100, headSha: null, isOpen: true },
      dispatchContext: { rootDir, hqRoot: rootDir, repo, reviewedSha: null },
      deliverAlertImpl: async () => { missingHeadAlerts++; }, logger: quiet });
    assert.equal(refused.namedReason, 'ama-head-unavailable');
    assert.equal(refused.dispatched, false);
  }
  assert.equal(missingHeadAlerts, 1);
  const missingReview = await maybeDispatchAmaCloser({ cfg: { enabled: true },
    reviewState: { headSha: null, reviewCycleExhausted: true },
    prMetadata: { prNumber: prNumber + 101, headSha, isOpen: true },
    dispatchContext: { rootDir, hqRoot: rootDir, repo, reviewedSha: null },
    readTemplateImpl: () => { throw new Error('unreviewed head cannot render a hammer prompt'); },
    deliverAlertImpl: async () => {}, logger: quiet });
  assert.equal(missingReview.namedReason, 'ama-reviewed-head-unavailable');
  assert.equal(missingReview.dispatched, false);
  const shadow = await shadowNextAction({ shared: wakeShared, env: {}, sink() {} });
  assert.equal(shadow.decision, wakeShared.decision);
  const { observeClosureResult, reviseClosureNextAction } = await import('../../src/ama/closure-next-action.mjs');
  for (const result of [{ reason: 'deferred-by-drain', drainEpoch: 'epoch-05' },
    { capacity: { inFlight: 7, cap: 7, workerClass: 'hammer' } }]) {
    const constrained = observeClosureResult(wakeShared, result);
    assert.equal(constrained.decision.action, wakeShared.decision.action);
    assert.equal(constrained.decision.actor, wakeShared.decision.actor);
    assert.equal(constrained.decision.reason, wakeShared.decision.reason);
    assert.equal(constrained.decision.queue.intent, 'dispatch');
    assert.deepEqual(constrained.decision.deadline, wakeShared.decision.deadline);
    assert.ok(constrained.decision.queue.deferredBy);
  }
  const stopped = observeClosureResult(wakeShared, { hammerStop: {
    predicate: 'synthetic-safety', refusal: { reasons: ['synthetic-safety'] } } });
  assert.equal(closureOwnerFromDecision(stopped.decision).actor, 'closure-recovery');
  assert.equal(stopped.decision.queue.intent, 'reconcile');
  const { evaluateHammerStopHold } = await import('../../src/ama/hammer-stop-hold.mjs');
  let stopPage;
  const held = await evaluateHammerStopHold({ ...retrySubject, hqRoot: rootDir, sharedNextAction: wakeShared,
    prMetadata: { headSha }, now: new Date().toISOString(),
    readAuditImpl: () => ({ attempts: [{ head: headSha, path: 'hammer', outcome: 'failed-without-merge',
      reason: 'blocking-findings-present', startedAt: new Date().toISOString() }] }),
    deliverAlertImpl: async (_text, options) => { stopPage = options; }, logger: quiet });
  assert.equal(held.action, 'hold');
  assert.equal(held.nextActionShared.decision.actor, 'closure-recovery');
  assert.equal(held.nextActionShared.decision, stopPage.payload.nextAction);

  const { observeDaemonGate, observeDaemonResult } = await import('../../src/ama/closure-next-action.mjs');
  const daemonSnapshot = deriveNextActionSnapshot({ base: wakeShared.snapshot,
    observations: { leases: { closer: null }, launches: { closer: null } } });
  const daemonShared = { snapshot: daemonSnapshot, decision: nextAction(daemonSnapshot) };
  assert.equal(daemonShared.decision.actor, 'daemon');
  // STOPSTALE-02: every R07 variant shares daemon-only supersession and
  // retains recovery ownership when CI becomes pending, with caps untouched.
  const stopAt = '2026-01-01T00:00:00.000Z';
  for (const [reason, evidence] of [
    ['automated-stop', { controls: { stop: { deterministic: true, recordedAt: stopAt } } }],
    ['lifetime-exhausted', { policy: { hammerCap: { lifetimeExhausted: true, recordedAt: stopAt } } }],
    ['retry-exhausted', { policy: { hammerCap: { retryExhausted: true, recordedAt: stopAt } } }],
    ['hammer-final-no-merge', { launches: { closer: { status: 'failed', headSha: retrySubject.headSha,
      outcome: 'no-merge', retryable: false, terminalAt: stopAt } } }],
  ]) {
    const snapshot = deriveNextActionSnapshot({ base: daemonSnapshot, observations: {
      ...evidence, policy: { ...daemonSnapshot.observations.policy.value, ...evidence.policy },
      reviews: { ...daemonSnapshot.observations.reviews.value, postedAt: '2026-01-01T00:01:00.000Z' },
    } });
    const before = JSON.stringify(snapshot);
    const decision = nextAction(snapshot);
    assert.equal(decision.actor, 'daemon');
    assert.ok(decision.evidenceRefs.includes(`stop-reason:${reason}`));
    const supersessionRef = ['lifetime-exhausted', 'retry-exhausted'].includes(reason)
      ? 'budget-superseded-by-zero-finding-review' : 'stop-superseded-by-exact-head-review';
    assert.ok(decision.evidenceRefs.includes(supersessionRef));
    const pending = nextAction(deriveNextActionSnapshot({ base: snapshot,
      observations: { checks: { conclusion: 'PENDING' } } }));
    assert.equal(pending.reason, reason);
    assert.equal(pending.actor, 'closure-recovery');
    assert.ok(pending.evidenceRefs.some(ref => ref.startsWith('supersession-not-fired:reselected:R11-pending:')));
    assert.equal(JSON.stringify(snapshot), before);
  }
  {
    // STOPSTALE-03: a legacy repeated alert cannot hide the earlier exhausted
    // lifetime budget when every counted dispatch has a confirmed receipt.
    const reviewedHead = retrySubject.headSha;
    const ledger = { lifetimeSuppressed: true, suppressed: true, jobKey: 'b'.repeat(40),
      alertedAt: '2026-01-01T00:02:00.000Z', lifetimeAttemptCount: 2,
      dispatchCharges: Object.fromEntries([1, 2].map(i => [`synthetic-charge-${i}`, {
        launchRequestId: `synthetic-launch-${i}`, consumerVersion: 1, attempt: 1,
        jobKey: 'b'.repeat(40), headSha: reviewedHead, chargedAt: stopAt, refundedBudgets: {},
      }])) };
    const cap = evaluateHammerRetryCap(ledger, { jobKey: reviewedHead, headSha: reviewedHead, lifetimeDispatchCeiling: 2 });
    assert.equal(cap.jobKeyChanged, true);
    const recovered = nextAction(deriveNextActionSnapshot({ base: daemonSnapshot, observations: {
      reviews: { ...daemonSnapshot.observations.reviews.value, verdict: 'comment-only',
        nonBlockingFindingState: 'known', nonBlockingFindingCount: 2, postedAt: '2026-01-01T00:01:00.000Z' },
      policy: { ...daemonSnapshot.observations.policy.value, strictMode: false,
        hammerCap: { lifetimeExhausted: cap.lifetimeCapExhausted, recordedAt: cap.recordedAt } },
    } }));
    assert.equal(recovered.action, 'daemon-merge');
    assert.ok(recovered.evidenceRefs.includes('stop-reason:lifetime-exhausted'));
  }
  const redDaemon = observeDaemonGate(daemonShared, { candidateHead: retrySubject.headSha,
    prState: 'OPEN', mergeable: 'MERGEABLE', requiredChecks: [{ name: 'unit', status: 'COMPLETED', conclusion: 'FAILURE' }] });
  assert.equal(redDaemon.decision.actor, 'hammer');
  const approvedSnapshot = deriveNextActionSnapshot({ base: daemonSnapshot, observations: {
    pr: { ...daemonSnapshot.observations.pr.value, labels: ['operator-approved'] },
    reviews: { ...daemonSnapshot.observations.reviews.value, operatorApprovedEvidence: {
      applied: true, actor: 'operator', observedRevisionRef: retrySubject.headSha,
      eventId: 'smoke-approval', observedAt: new Date().toISOString() } },
    policy: { ...daemonSnapshot.observations.policy.value, operatorLogins: ['operator'] },
  } });
  const approvedDaemon = { snapshot: approvedSnapshot, decision: nextAction(approvedSnapshot) };
  assert.equal(approvedDaemon.decision.row, 'R13-approved-head');
  const exhaustedDaemon = observeDaemonResult(approvedDaemon, {
    disposition: 'failed-closed', reason: 'merge-retry-budget-exhausted', attempts: 2 });
  assert.equal(exhaustedDaemon.decision.row, 'R08-retry');
  assert.equal(exhaustedDaemon.decision.actor, 'hammer');
  const recoveringCi = observeDaemonResult(daemonShared, { reason: 'not-eligible', ciMergePathPending: true });
  assert.equal(recoveringCi.decision.actor, 'ci');
  const liveHammer = reviseClosureNextAction(daemonShared, { launches: {
    closer: { headSha: retrySubject.headSha, row: { status: 'running' } } } });
  assert.equal(liveHammer.decision.queue.intent, 'owned');
  const receipt = observeDaemonResult(daemonShared, { disposition: 'merged', merged: true });
  assert.equal(receipt.decision.actor, 'closure-recovery');
  assert.equal(receipt.decision.reason, 'merge-receipt-unconfirmed');
  assert.equal(daemonShared.decision.actor, 'daemon');

  const { remediationCloseout } = await import('../../src/remediation-closeout.mjs');
  const closeoutAt = '2026-01-01T00:00:00.000Z';
  const closeoutJob = { repo: 'subject-closeout', prNumber: 1, revisionRef: 'a'.repeat(40),
    completedAt: closeoutAt, remediationPlan: { currentRound: 2, maxRounds: 2 } };
  const closeoutSnapshot = deriveNextActionSnapshot({ head: headSha, observedAt: closeoutAt, observations: {
    policy: { autonomousMergeExecutionEnabled: true }, leases: { closer: null }, launches: { closer: null } } });
  for (const state of ['pending', 'green', 'failed']) {
    const shared = remediationCloseout({ rootDir, job: closeoutJob, snapshot: closeoutSnapshot,
      headSha, workerPushedHeadSha: headSha, completedAt: closeoutAt, ciGate: { headSha, state } });
    assert.equal(shared.decision.action, state === 'pending' ? 'wait-for-CI' : 'hammer');
    assert.equal(closeoutRereview(shared).requested, false);
    assert.equal(shared.decision.deadline.anchoredAt, closeoutAt);
    assert.equal(closeoutJob.remediationPlan.currentRound, 2);
  }
  const nonFinalCloseout = remediationCloseout({ rootDir,
    job: { ...closeoutJob, remediationPlan: { currentRound: 1, maxRounds: 2 } },
    snapshot: closeoutSnapshot, headSha, workerPushedHeadSha: headSha,
    completedAt: closeoutAt, ciGate: { headSha, state: 'pending' } });
  assert.equal(nonFinalCloseout.decision.action, 'wait-for-CI');
  assert.equal(closeoutRereview(nonFinalCloseout).requested, true);
  const closeoutDb = openReviewStateDb(rootDir);
  closeoutDb.prepare(`INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,review_status,revision_ref)
    VALUES (?,?,'2026-01-01','gemini','posted',?)`).run(closeoutJob.repo, closeoutJob.prNumber, closeoutJob.revisionRef);
  assert.equal(requestReviewRereview({ db: closeoutDb, rootDir, repo: closeoutJob.repo,
    prNumber: closeoutJob.prNumber, targetRevisionRef: headSha, requestedAt: closeoutAt,
    reason: 'Synthetic non-final closeout.', logger: quiet }).triggered, true);
  const admissionRow = closeoutDb.prepare('SELECT review_status,revision_ref FROM reviewed_prs WHERE repo=? AND pr_number=?')
    .get(closeoutJob.repo, closeoutJob.prNumber);
  assert.equal(admissionRow.review_status, 'pending');
  assert.equal(admissionRow.revision_ref, headSha);
  closeoutDb.close();
  const unreadableSubject = { ...retrySubject, prNumber: prNumber + 11 };
  updateAmaCloserDispatchRecord(rootDir, unreadableSubject, () => ({ ...unreadableSubject,
    state: 'dispatched', launchRequestId: 'synthetic-unreadable', lastObservedStatus: 'starting',
    lastAttemptedAt: new Date().toISOString() }));
  const unreadableActive = await findActiveAmaCloserLaunches(rootDir, {
    readLaunchRequestStatusImpl: () => ({ ok: false, reason: 'query-failed' }), log: quiet,
  });
  assert.equal(unreadableActive.find(row => row.launchRequestId === 'synthetic-unreadable').holdsCapacity, true);
  const { createHammerScratchDir, cleanupHammerScratchDir, hammerScratchEnvironment,
    amaCloserDispatchFilePath } = await import('../../src/ama/dispatch-closer.mjs');
  const { sweepHammerScratchDirs, HAMMER_SCRATCH_MAX_AGE_MS,
    HAMMER_SCRATCH_PROBE_GRACE_MS } = await import('../../src/ama/hammer-scratch-sweep.mjs');
  const promptDir = join(rootDir, 'data', 'follow-up-jobs', 'ama-closer-prompts');
  const scratchDir = createHammerScratchDir(promptDir);
  const tempEnv = hammerScratchEnvironment(scratchDir, {});
  assert.equal(tempEnv.TMPDIR, scratchDir);
  assert.equal(tempEnv.PYTEST_ADDOPTS,
    `--basetemp=${JSON.stringify(join(scratchDir, 'tmp-tests'))} -o tmp_path_retention_count=1`);
  mkdirSync(join(scratchDir, 'tmp-tests'));
  const scratchRecord = { scratchDir, promptDir, pid: 12345 };
  assert.equal(cleanupHammerScratchDir(scratchRecord, quiet, { processKillImpl: () => {} }), false);
  assert.equal(existsSync(scratchDir), true);
  assert.equal(cleanupHammerScratchDir(scratchRecord, quiet, { processKillImpl: () => {
    throw Object.assign(new Error('synthetic absent process'), { code: 'ESRCH' });
  } }), true);
  assert.equal(existsSync(join(scratchDir, 'tmp-tests')), false);
  const staleScratch = createHammerScratchDir(promptDir);
  const scratchNow = Date.now();
  const scratchOld = new Date(scratchNow - HAMMER_SCRATCH_MAX_AGE_MS - HAMMER_SCRATCH_PROBE_GRACE_MS - 60_000);
  utimesSync(staleScratch, scratchOld, scratchOld);
  const scratchOwner = amaCloserDispatchFilePath(rootDir, { repo, prNumber: 987, headSha: 'synthetic-scratch-head' });
  mkdirSync(dirname(scratchOwner), { recursive: true });
  writeFileSync(scratchOwner, JSON.stringify({ repo, prNumber: 987, headSha: 'synthetic-scratch-head',
    scratchDir: staleScratch, promptDir, state: 'launch-terminal', lastObservedStatus: 'succeeded' }));
  const scratchOptions = { logger: quiet,
    readProcessSnapshotImpl: () => ({ ps: '123 synthetic-idle-process', lsof: '', cwdTimedOut: true }),
    readWorkerStatusImpl: refuse, readLaunchRequestStatusImpl: refuse, readPullRequestStateImpl: refuse };
  assert.equal((await sweepHammerScratchDirs(rootDir, { ...scratchOptions,
    nowMs: scratchNow - HAMMER_SCRATCH_PROBE_GRACE_MS })).length, 0);
  assert.equal(existsSync(staleScratch), true);
  assert.equal((await sweepHammerScratchDirs(rootDir, { ...scratchOptions, nowMs: scratchNow })).length, 1);
  assert.equal(existsSync(staleScratch), false);
  const cursorRoot = join(rootDir, 'synthetic-cursor-sweep');
  const cursorPromptDir = join(cursorRoot, 'data', 'follow-up-jobs', 'ama-closer-prompts');
  const cursorTrees = [];
  for (let index = 0; index < 3; index += 1) {
    const path = createHammerScratchDir(cursorPromptDir);
    const at = new Date(scratchOld.getTime() + index * 1000);
    utimesSync(path, at, at);
    const owner = amaCloserDispatchFilePath(cursorRoot, { repo, prNumber: index + 1, headSha: 'synthetic-cursor-head' });
    mkdirSync(dirname(owner), { recursive: true });
    writeFileSync(owner, JSON.stringify({ scratchDir: path, state: 'dispatched',
      launchRequestId: `synthetic-cursor-${index}`, lastObservedStatus: 'succeeded' }));
    cursorTrees.push(path);
  }
  const visits = [];
  const cursorOptions = { logger: quiet, nowMs: scratchNow, scanBudgetMs: 1000, maxRemovals: 1,
    readProcessSnapshotImpl: () => ({ ps: '123 synthetic-idle-process', lsof: 'p123\nn/fixture/unrelated' }),
    readLaunchRequestStatusImpl: ({ launchRequestId, timeoutMs }) => {
      assert.ok(timeoutMs > 1000 && timeoutMs <= 10_000);
      visits.push(launchRequestId);
      return { ok: true, row: { status: 'succeeded' } };
    },
    readWorkerStatusImpl: ({ launchRequestId }) => ({ ok: true,
      row: { status: launchRequestId === 'synthetic-cursor-0' ? 'running' : 'succeeded' } }),
  };
  assert.equal((await sweepHammerScratchDirs(cursorRoot, cursorOptions)).length, 1);
  assert.equal(existsSync(cursorTrees[0]), true);
  assert.equal(existsSync(cursorTrees[1]), false);
  const { sweepHammerScratchDirs: restartedScratchSweep } = await import('../../src/ama/hammer-scratch-sweep.mjs?synthetic-smoke-restart');
  assert.equal((await restartedScratchSweep(cursorRoot, cursorOptions)).length, 1);
  assert.equal(existsSync(cursorTrees[0]), true);
  assert.equal(existsSync(cursorTrees[2]), false);
  assert.deepEqual(visits.slice(0, 3), ['synthetic-cursor-0', 'synthetic-cursor-1', 'synthetic-cursor-2']);
  const { withHammerPublication, activeHammerPublication, retireHammerPublication } = await import('../../src/ama/hammer-publication-ownership.mjs');
  const { closerSuccessorPath, createCloserSuccessorDeadlineSweep, readCloserSuccessor, requestCloserSuccessor, settleCloserSuccessor } = await import('../../src/ama/closer-successor.mjs');
  const custodyHead = 'd'.repeat(40), custodyNow = '2030-01-01T00:00:00.000Z';
  const custody = { rootDir, repo: 'fixture/custody', prNumber: 71, headSha: custodyHead, now: custodyNow };
  const controllerPath = join(rootDir, 'synthetic-publication-controller.json');
  writeFileSync(controllerPath, JSON.stringify({ state: 'running', controllerPid: process.pid,
    startedAt: custodyNow, token: 'synthetic' }));
  const custodyProbe = () => activeHammerPublication({ ...custody, now: Date.parse(custodyNow), isAlive: () => true });
  await withHammerPublication({ ...custody, env: { HAM_CONTROLLER_RECORD: controllerPath,
    HAM_CONTROLLER_PID: String(process.pid), HAM_CONTROLLER_TOKEN: 'synthetic' } }, async () => {
    assert.equal(custodyProbe().reason, 'closer-publication-in-progress');
    return { head: custodyHead };
  });
  assert.equal(custodyProbe().reason, 'active-closer-published-head');
  retireHammerPublication(rootDir, custody);
  assert.equal(custodyProbe(), null);
  let successors = 0, ownerlessAlerts = 0;
  const successorInput = { ...custody, reviewBody: 'Synthetic refusing finding', source: 'closer-ended-without-merge' };
  const successorHandoff = async () => { successors++; return { remediation: { jobId: 'synthetic-successor' } }; };
  for (let pass = 0; pass < 2; pass++) {
    requestCloserSuccessor(successorInput);
    assert.equal((await settleCloserSuccessor({ ...successorInput, handoffImpl: successorHandoff })).status, 'successor-enrolled');
  }
  assert.equal(successors, 1);
  const refusedInput = { ...successorInput, headSha: 'e'.repeat(40) };
  requestCloserSuccessor(refusedInput);
  assert.equal((await settleCloserSuccessor({ ...refusedInput, enabled: false,
    observeWaitImpl: async () => { ownerlessAlerts++; } })).status, 'needs-closer');
  assert.equal(ownerlessAlerts, 1);
  assert.equal((await settleCloserSuccessor({ ...refusedInput, handoffImpl: successorHandoff })).status, 'successor-enrolled');
  assert.equal((await settleCloserSuccessor({ ...refusedInput, handoffImpl: successorHandoff })).status, 'successor-enrolled');
  assert.equal(successors, 2);
  const legacyInput = { ...successorInput, headSha: 'f'.repeat(40) };
  const legacyRecord = requestCloserSuccessor(legacyInput);
  writeFileSync(closerSuccessorPath(rootDir, legacyInput),
    JSON.stringify({ ...legacyRecord, status: 'ownerless-closer-no-merge' }));
  for (let pass = 0; pass < 2; pass++) {
    assert.equal((await settleCloserSuccessor({ ...legacyInput, handoffImpl: successorHandoff })).status, 'successor-enrolled');
  }
  assert.equal(successors, 3);
  const selectedInput = { ...successorInput, prNumber: 78 };
  requestCloserSuccessor(selectedInput);
  const remediator = { head: custodyHead, action: 'remediate', actor: 'remediator',
    reason: 'review-findings', decisionKey: 'fixture-remediation' };
  const selected = await settleCloserSuccessor({ ...selectedInput, admitted: false, handoffDecision: remediator,
    observeWaitImpl: async () => { ownerlessAlerts++; } });
  assert.equal(selected.status, 'decision-owned');
  assert.deepEqual(selected.nextAction, remediator);
  assert.equal(ownerlessAlerts, 1);
  assert.equal((await settleCloserSuccessor({ ...selectedInput, handoffImpl: successorHandoff })).status, 'successor-enrolled');
  assert.equal(successors, 4);
  const fallbackInput = { ...selectedInput, prNumber: 80 };
  requestCloserSuccessor(fallbackInput);
  await settleCloserSuccessor({ ...fallbackInput, handoffDecision: remediator });
  const returnedToHammer = await settleCloserSuccessor({ ...fallbackInput, allowHammerFallback: true,
    handoffImpl: async () => ({ action: 'fallback' }) });
  assert.equal(returnedToHammer.status, 'successor-pending', 'closer-successor.10 returns successor custody');
  assert.equal(returnedToHammer.action, 'fallback');
  assert.equal(returnedToHammer.owner, undefined);
  assert.equal(returnedToHammer.nextAction, undefined);
  assert.equal(returnedToHammer.fallbackAt, custodyNow);
  const refusalInput = { ...selectedInput, prNumber: 81 };
  requestCloserSuccessor(refusalInput);
  await settleCloserSuccessor({ ...refusalInput, handoffDecision: remediator });
  const returnedToCloser = await settleCloserSuccessor({ ...refusalInput, admitted: false,
    observeWaitImpl: async () => { ownerlessAlerts++; } });
  assert.equal(returnedToCloser.status, 'needs-closer', 'closer-successor.11 reinstates refusal paging');
  assert.equal(returnedToCloser.owner, undefined);
  assert.equal(returnedToCloser.nextAction, undefined);
  assert.equal(returnedToCloser.escalatedAt, custodyNow);
  assert.equal(ownerlessAlerts, 2);

  const successorDeadlineRoot = join(rootDir, 'successor-deadline');
  const deadlineInput = { ...successorInput, rootDir: successorDeadlineRoot };
  const pending = { ...deadlineInput, prNumber: 72 };
  const needsCloser = { ...deadlineInput, prNumber: 73 };
  const terminal = { ...deadlineInput, prNumber: 74 };
  const moved = { ...deadlineInput, prNumber: 75 };
  const enrolled = { ...deadlineInput, prNumber: 76 };
  const fallback = { ...deadlineInput, prNumber: 77 };
  for (const subject of [pending, needsCloser, terminal, moved, enrolled, fallback]) requestCloserSuccessor(subject);
  assert.equal((await settleCloserSuccessor({ ...fallback, allowHammerFallback: true,
    handoffImpl: async () => ({ action: 'fallback' }) })).action, 'fallback');
  for (let elapsed = 30_000; elapsed < 1_800_000; elapsed += 30_000) {
    await assert.rejects(settleCloserSuccessor({ ...needsCloser, enabled: false,
      now: new Date(Date.parse(custodyNow) + elapsed).toISOString(),
      observeWaitImpl: async () => { throw new Error('synthetic page failure'); } }), /synthetic page failure/);
  }
  const operator = { head: custodyHead, action: 'operator-hold', actor: 'operator',
    reason: 'merge-disabled-for-repository', decisionKey: 'fixture-operator-hold' };
  const disabledSubject = { ...deadlineInput, prNumber: 79 };
  requestCloserSuccessor(disabledSubject);
  await assert.rejects(settleCloserSuccessor({ ...disabledSubject, admitted: false,
    observeWaitImpl: async () => { throw new Error('synthetic page failure'); } }), /synthetic page failure/);
  const operatorReceipt = await settleCloserSuccessor({ ...disabledSubject, enabled: false, handoffDecision: operator,
    observeWaitImpl: async () => assert.fail('operator custody ends successor paging') });
  assert.equal(operatorReceipt.status, 'decision-owned');
  assert.deepEqual(operatorReceipt.nextAction, operator);
  await settleCloserSuccessor({ ...enrolled, handoffImpl: successorHandoff });
  const pages = [];
  const probes = [];
  let closerLive = null;
  let settledHeadsClosed = false;
  let sweepTime = Date.parse(custodyNow) + 1_799_999;
  const sweepOptions = { rootDir: successorDeadlineRoot, now: () => sweepTime,
    hasLiveCloserImpl: async (_root, identity) => identity.prNumber === pending.prNumber && closerLive,
    readLive: async (_repo, number) => {
      probes.push(number);
      const closed = settledHeadsClosed && [fallback.prNumber, enrolled.prNumber, disabledSubject.prNumber].includes(number);
      return { state: number === terminal.prNumber ? 'merged' : closed ? 'closed' : 'open',
        headRefOid: number === moved.prNumber ? 'a'.repeat(40) : custodyHead };
    },
    observeWaitImpl: args => observeClosureWait({ ...args, pageImpl: async message => { pages.push(message); } }),
  };
  async function sweepAt(time) {
    sweepTime = time;
    const sweep = createCloserSuccessorDeadlineSweep(sweepOptions);
    try { await sweep.tick(); await sweep.tick(); }
    finally { await sweep.stop(); }
  }
  await sweepAt(sweepTime);
  assert.deepEqual(pages, []);
  assert.deepEqual(probes, []);
  await sweepAt(Date.parse(custodyNow) + 1_800_000);
  assert.equal(pages.length, 1);
  assert.ok(pages[0].includes(`PR ${needsCloser.prNumber}@`));
  closerLive = false;
  await sweepAt(Date.parse(custodyNow) + 1_850_000);
  assert.equal(pages.length, 1, 'unknown closer observation backs off across restarts');
  await sweepAt(Date.parse(custodyNow) + 2_100_000);
  assert.equal(pages.length, 2);
  for (const subject of [pending, needsCloser]) {
    assert.ok(pages.some(page => page.includes(`PR ${subject.prNumber}@`) && page.includes('closer-successor-overdue')));
  }
  await sweepAt(Date.parse(custodyNow) + 2_130_000);
  assert.equal(pages.length, 2, 'pages deduplicate across sweep restarts');
  assert.equal(probes.filter(number => number === needsCloser.prNumber).length, 1, 'paged receipts back off retirement probes');
  for (const subject of [fallback, enrolled, disabledSubject]) {
    assert.equal(probes.filter(number => number === subject.prNumber).length, 1);
    assert.equal(readCloserSuccessor(successorDeadlineRoot, subject).retiredAt, undefined);
  }
  for (const subject of [terminal, moved]) {
    assert.equal(probes.filter(prNumber => prNumber === subject.prNumber).length, 1);
  }
  settledHeadsClosed = true;
  await sweepAt(Date.parse(custodyNow) + 1_800_000 + 86_400_000);
  for (const subject of [fallback, enrolled, disabledSubject]) {
    assert.ok(readCloserSuccessor(successorDeadlineRoot, subject).retiredAt);
  }
  await sweepAt(Date.parse(custodyNow) + 1_800_000 + 7 * 86_400_000);
  for (const subject of [terminal, moved]) {
    assert.equal(existsSync(closerSuccessorPath(successorDeadlineRoot, subject)), false);
    assert.equal(existsSync(`${closerSuccessorPath(successorDeadlineRoot, subject)}.lock`), false);
  }
  evidence = { trailerlessPublicationDeferred: true, mergedPublicationRetired: true, successorEnrolledOnce: true, refusedSuccessorAlerted: true, legacySuccessorRecovered: true, overdueSuccessorsPagedOnce: true, hammers, finalFixAllQueuedBeforeHammer: true, finalFixAllTerminalFallback: true, cleanBranchHoldSettled: true, unchangedHeadHasNoPublicationDebt: true, nullHeadConfirmed: true, unknownBranchRetryRecovered: true, terminalScratchRemoved: true, drainingScratchRetained: true, privatePytestTemp: true, agedCwdTimeoutReclaimed: true, scratchCursorResumed: true, scratchLedgerClockIndependent: true, drainResumedNextPass: true, drainCountersUnchanged: true, drainHintExpiredWithoutCloser: true, legacyDrainHintRetired: true, hammerRangeValidated: true, noHammerReviewRequest: true, claimPreserved: true, reviewedHeadRecorded: true,
    headlessPostRequeuedOnce: true, terminalRetryable: true, terminalCapacityFreed: true, terminalNoMergeReclaimedSamePass: true,
    autoMergeHeld: true, autoMergeBoundReleased: true, unreadableCapacityReserved: true,
    wakeRearmed: true, expiredWakeRearmed: true, missingHeadAlertDeduplicated: true, selectedSuccessorOwnerRecorded: true,
    remediationCloseoutOwned: true, terminalRecoveryHandedToHammer: true,
    endedRoundRecovered: true, spentRoundHammerOwned: true,
    unreadableRecoveryFenced: true, merged: true, remoteHeadMatches: true };
} else if (scenario === 'ci-blocked') {
  const ceilingDb = openReviewStateDb(rootDir); ceilingDb.transaction(() => ensureReviewStateSchema(ceilingDb))();
  const ceilingPr = 8, ceilingLogs = [];
  const { remediationReviewRequest, pendingExplicitReviewIntent } = await import('../../src/explicit-review-intent.mjs');
  ceilingDb.prepare(`INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,review_status,reviewer_head_sha)
    VALUES (?,?,'2026-01-01','gemini','posted',?)`).run(repo, ceilingPr, base);
  ceilingDb.prepare(`INSERT INTO reviewer_passes(repo,pr_number,attempt_number,reviewer_class,pass_kind,
    started_at,ended_at,status,head_sha,body_md) VALUES (?,?,1,'gemini','first-pass',
    '2026-01-01','2026-01-01','completed',?,?)`).run(repo, ceilingPr, base, cleanBody.replace('Approved', 'Comment only'));
  assert.equal(requestReviewRereview({ db: ceilingDb, rootDir, repo, prNumber: ceilingPr,
    targetRevisionRef: headSha, reason: 'Worker requests a review after CI repair',
    explicitReviewRequest: remediationReviewRequest('fixture-ci-closeout', 2) }).triggered, true);
  for (let tick = 0; tick < 2; tick++) {
    assert.equal(routeCappedReviewToClosure({ db: ceilingDb, repo, prNumber: ceilingPr, headSha, ceiling: 1,
      row: ceilingDb.prepare('SELECT * FROM reviewed_prs WHERE pr_number=?').get(ceilingPr),
      logger: { log: line => ceilingLogs.push(line) } }), true);
  }
  assert.equal(ceilingLogs.length, 1);
  assert.equal(ceilingDb.prepare('SELECT reviewer_head_sha FROM reviewed_prs WHERE pr_number=?').get(ceilingPr).reviewer_head_sha, base);
  assert.equal(pendingExplicitReviewIntent(ceilingDb, { repo, prNumber: ceilingPr, headSha }), undefined);
  ceilingDb.close();
  const ceilingShared = matrixPair({ checks: { conclusion: 'FAILURE' } });
  assert.equal(requestEligibleHammerWake({ rootDir, repo: 'subject-07', prNumber: ceilingPr,
    headSha: ceilingShared.decision.head, shared: ceilingShared,
    log: quiet, requestWatcherWakeImpl: () => ({ requested: true }) }).outcome, 'requested');
  const pendingIdentity = { ...identity(), headSha: base };
  const pendingLease = acquireAmaCloserLease({ ...pendingIdentity, watcherPid: 4242 }).lease;
  const leaseNowMs = Date.now();
  assert.equal(isReclaimablePendingAmaCloserLease(pendingLease, { now: leaseNowMs,
    processKillImpl() { throw Object.assign(new Error('synthetic ESRCH'), { code: 'ESRCH' }); } }), true);
  assert.deepEqual(readAmaCloserLease(rootDir, pendingIdentity), pendingLease);
  const foreignPendingLease = { ...pendingLease, holderHost: `${pendingLease.holderHost}.foreign`,
    acquiredAt: new Date(leaseNowMs).toISOString() };
  let foreignPidProbes = 0;
  const foreignOptions = { now: leaseNowMs,
    processKillImpl() { foreignPidProbes++; throw Object.assign(new Error('synthetic ESRCH'), { code: 'ESRCH' }); } };
  assert.equal(isReclaimablePendingAmaCloserLease(foreignPendingLease, foreignOptions), false);
  assert.equal(isReclaimablePendingAmaCloserLease(foreignPendingLease, { ...foreignOptions,
    now: leaseNowMs + AMA_CLOSER_PENDING_LEASE_RECLAIM_AGE_MS + 1 }), true);
  assert.equal(foreignPidProbes, 0);
  const ciGate = { state: 'failed', headSha, failedChecks: [{ name: 'synthetic-ci', conclusion: 'FAILURE' }], pendingChecks: [] };
  let ciBlockerPages = 0;
  for (const exhausted of [false, true]) {
    const admission = await guardRereviewCiBeforeReviewer({ ...identity(), passKind: 'rereview', reviewerHeadSha: headSha,
      inspectCiImpl: async () => ciGate, latestJobFinder: () => exhausted ? { jobPath: 'synthetic', job: { status: 'stopped', remediationPlan: { stop: { code: 'no-progress' } } } } : null,
      summarizeLedgerImpl: () => ({ completedRoundsForPR: 3, latestMaxRounds: 3 }),
      execFileImpl: refuse, deliverAlertImpl: async () => { ciBlockerPages++; }, log: quiet });
    assert.equal(admission.proceed, false); assert.equal(admission.parkReviewStatus, 'ci-blocked'); assert.equal(admission.hammerOwner, true);
  }
  assert.equal(ciBlockerPages, 1, 'ownerless CI pages once per head across admission polls');
  for (const status of ['pending', 'in_progress', 'inProgress']) {
    const activeAdmission = await guardRereviewCiBeforeReviewer({ ...identity(), passKind: 'rereview', reviewerHeadSha: headSha,
      inspectCiImpl: async () => ciGate, latestJobFinder: () => ({ jobPath: 'synthetic', job: { status } }),
      requeueImpl: refuse, execFileImpl: refuse, deliverAlertImpl: refuse, log: { warn: refuse } });
    assert.equal(activeAdmission.reason, 'ci-regression-remediation-active');
    assert.equal(activeAdmission.proceed, false);
  }
  const finalJob = buildFollowUpJob({ repo, prNumber, reviewerModel: 'codex', revisionRef: base,
    reviewBody: '## Verdict\nComment only' });
  finalJob.status = 'completed';
  finalJob.finalRound = 'comment-only';
  finalJob.reReview = { requested: false, status: 'suppressed', suppressed: 'comment-only-final-round' };
  finalJob.remediationPlan.currentRound = 1;
  finalJob.remediationPlan.maxRounds = 1;
  finalJob.remediationPlan.rounds = [{ round: 1, state: 'completed', startHeadSha: base, resultingHeadSha: headSha }];
  const completedDir = join(rootDir, 'data/follow-up-jobs/completed'); mkdirSync(completedDir, { recursive: true });
  const finalPath = join(completedDir, `${finalJob.jobId}.json`);
  writeFollowUpJob(finalPath, finalJob);
  const finalBytes = readFileSync(finalPath, 'utf8');
  const finalAdmission = await guardRereviewCiBeforeReviewer({ ...identity(), passKind: 'rereview', reviewerHeadSha: headSha,
    inspectCiImpl: async () => ciGate, requeueImpl: refuse, execFileImpl: refuse, deliverAlertImpl: refuse, log: quiet });
  assert.equal(finalAdmission.reason, 'ci-regression-hammer-owned');
  assert.equal(finalAdmission.hammerOwner, true);
  assert.throws(() => requeueFollowUpJobForNextRound({ rootDir, jobPath: finalPath }), /completed:comment-only-final-round/);
  assert.equal(readFileSync(finalPath, 'utf8'), finalBytes);
  const incompleteAdmission = await guardRereviewCiBeforeReviewer({ ...identity(), passKind: 'rereview',
    reviewerHeadSha: headSha, inspectCiImpl: async () => ciGate,
    latestJobFinder: () => ({ jobPath: finalPath, job: { ...finalJob, finalRound: undefined } }),
    requeueImpl: () => ({ job: { status: 'pending' } }),
    execFileImpl: refuse, deliverAlertImpl: refuse, log: quiet });
  assert.equal(incompleteAdmission.reason, 'ci-regression-requeued');
  const labelJob = buildFollowUpJob({ repo, prNumber: 43, branch: 'synthetic', reviewerModel: 'codex', revisionRef: base,
    reviewBody: '## Blocking issues\n- **Guarded change**\n  - **File:** fixture.md\n  - **Problem:** operator-label-required:live-pack-edit-approved\n\n## Verdict\nRequest changes\n' });
  labelJob.status = 'stopped';
  labelJob.remediationPlan.currentRound = 1;
  labelJob.remediationPlan.maxRounds = 3;
  labelJob.remediationPlan.stop = { code: 'operator-label-required:live-pack-edit-approved' };
  const labelPath = join(rootDir, 'data/follow-up-jobs/stopped', `${labelJob.jobId}.json`);
  writeFollowUpJob(labelPath, labelJob);
  let labelPages = 0;
  const labelAdmissionArgs = { ...identity(), prNumber: 43, passKind: 'rereview', reviewerHeadSha: headSha,
    inspectCiImpl: async () => ciGate, log: quiet, execFileImpl: refuse,
    deliverAlertImpl: async () => { labelPages++; }, readOperatorLabelImpl: () => null };
  const absentLabel = await guardRereviewCiBeforeReviewer(labelAdmissionArgs);
  assert.equal(absentLabel.needsOperator, true);
  assert.match(absentLabel.closureBlocker, /operator-label-required:live-pack-edit-approved/);
  assert.equal(labelPages, 1);
  const satisfiedLabel = await guardRereviewCiBeforeReviewer({ ...labelAdmissionArgs,
    readOperatorLabelImpl: () => ({ repo, prNumber: 43, label: 'live-pack-edit-approved', eventId: 'synthetic-label',
      actor: 'synthetic-operator', appliedAt: '2026-01-01', observedAt: '2026-01-01', headSha }) });
  assert.equal(satisfiedLabel.reason, 'ci-regression-requeued');
  assert.equal(satisfiedLabel.job.revisionRef, headSha);
  assert.equal(satisfiedLabel.job.remediationPlan.currentRound, 1);
  assert.equal(satisfiedLabel.job.remediationPlan.maxRounds, 3);
  assert.equal(satisfiedLabel.job.remediationPlan.operatorLabelSatisfactions.at(-1).eventId, 'synthetic-label');
  const commentJob = buildFollowUpJob({ repo, prNumber: 44, branch: 'synthetic', reviewerModel: 'codex', revisionRef: base,
    reviewBody: '## Blocking issues\n- None.\n\n## Non-blocking issues\n- None.\n\n## Verdict\nComment only\n' });
  commentJob.status = 'stopped';
  commentJob.remediationPlan.currentRound = 1;
  commentJob.remediationPlan.maxRounds = 3;
  commentJob.remediationPlan.stop = { code: 'stale-review-head' };
  const commentPath = join(rootDir, 'data/follow-up-jobs/stopped', `${commentJob.jobId}.json`);
  writeFollowUpJob(commentPath, commentJob);
  const commentAdmission = await guardRereviewCiBeforeReviewer({ ...identity(), prNumber: 44, passKind: 'rereview', reviewerHeadSha: headSha,
    inspectCiImpl: async () => ciGate, execFileImpl: refuse, deliverAlertImpl: refuse, log: quiet });
  assert.equal(commentAdmission.reason, 'ci-regression-requeued');
  const commentBody = readFollowUpJob(commentAdmission.jobPath).reviewBody;
  assert.doesNotMatch(commentBody.split('## Non-blocking issues')[0], /- None\./);
  assert.match(commentBody, /## Verdict\nRequest changes/);
  assert.match(commentBody, /## Non-blocking issues\n- None\./);
  const finalProof = await fetchHammerHeadRange({ repo, reviewedHead: base, currentHead: headSha, hammerBaseHead: headSha,
    rootDir, prNumber, env: {}, get: async path => {
      assert.equal(path, `repos/${repo}/compare/${base}...${headSha}`);
      return { status: 'ahead' };
    } });
  assert.equal(finalProof.proof, 'completed-remediation-round-chain');
  const db = openReviewStateDb(rootDir); db.transaction(() => ensureReviewStateSchema(db))();
  db.prepare(`INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,review_status,reviewer_session_uuid)
    VALUES (?,?,'2026-01-01','gemini','reviewing','synthetic-session')`).run(repo, prNumber);
  assert.equal(prepareMarkRereviewCiBlocked(db).run('2026-01-01','red CI','2026-01-01',headSha,headSha,'synthetic-session',repo,prNumber).changes, 1);
  assert.equal(db.prepare('SELECT review_status FROM reviewed_prs WHERE pr_number=?').get(prNumber).review_status, 'ci-blocked'); db.close();

  const repairShared = matrixPair({ checks: { conclusion: 'FAILURE' } });
  const wake = requestEligibleHammerWake({ rootDir, repo: 'subject-07', prNumber,
    headSha: repairShared.decision.head, shared: repairShared, log: quiet,
    requestWatcherWakeImpl: () => ({ requested: true }) });
  assert.equal(wake.outcome, 'requested');
  const repairConclusions = ['FAILURE', 'TIMED_OUT', 'CANCELLED', 'STARTUP_FAILURE', 'ACTION_REQUIRED', 'ERROR'];
  for (const conclusion of repairConclusions) {
    assert.equal(matrixPair({ checks: { conclusion } }).decision.action, 'hammer');
  }
  const promptDir = join(rootDir, 'data', 'smoke-intent-prompts');
  mkdirSync(promptDir, { recursive: true });
  const promptPath = join(promptDir, `${repo.replace('/', '-')}-pr-${prNumber}-${base}-hammer-scratch-smoke.md`);
  writeFileSync(promptPath, 'synthetic unlaunched prompt');
  const intent = { ...identity(), targetRemediationSha: headSha, state: 'dispatching',
    promptDir, dispatchTimeoutMs: 600_000, lastAttemptedAt: '2026-01-01T00:00:00Z' };
  updateAmaCloserDispatchRecord(rootDir, identity(), () => intent);
  const leaseBefore = acquireAmaCloserLease({ ...identity(), now: intent.lastAttemptedAt,
    watcherPid: process.pid }).lease;
  const liveNow = '2026-01-01T00:01:00Z';
  settleRefusedHammerWake({ rootDir, identity: identity(), intent, now: liveNow,
    wake: { outcome: 'requested' }, result: { dispatched: false } });
  assert.equal(readAmaCloserDispatchRecord(rootDir, identity()).state, 'dispatching');
  assert.equal(existsSync(promptPath), true);
  assert.deepEqual(readAmaCloserLease(rootDir, identity()), leaseBefore);
  updateAmaCloserDispatchRecord(rootDir, identity(), record => ({ ...record, promptPath }));
  settleRefusedHammerWake({ rootDir, identity: identity(), intent,
    wake: { outcome: 'duplicate' }, result: { dispatched: false, reason: 'synthetic-refusal' } });
  assert.equal(readAmaCloserDispatchRecord(rootDir, identity()).reason, undefined);
  assert.equal(readAmaCloserDispatchRecord(rootDir, identity()).state, 'dispatching');
  assert.deepEqual(readAmaCloserLease(rootDir, identity()), leaseBefore);
  assert.equal(existsSync(promptPath), true);
  const recoveryNow = '2026-01-02T00:00:00Z';
  const inspectionPages = [];
  const unknownIntent = await reconcilePreReceiptIntent(rootDir, identity(), {
    readPullRequestStateImpl: async () => ({ state: 'OPEN' }),
    deliverAlertImpl: async (text, options) => { inspectionPages.push({ text, ...options }); },
    now: recoveryNow, readIntentReceiptImpl: () => assert.fail('legacy intent has no keyed lookup'),
  });
  assert.equal(unknownIntent.status, 'unknown');
  assert.equal(unknownIntent.record.preReceiptReconciliation.status, 'inspection-required');
  assert.equal(inspectionPages.length, 1);
  assert.equal(inspectionPages[0].payload.headSha, headSha);
  assert.deepEqual(await findActiveAmaCloserLaunches(rootDir, { now: recoveryNow, log: quiet }), []);
  await reconcilePreReceiptIntent(rootDir, identity(), {
    readPullRequestStateImpl: async () => ({ state: 'OPEN' }), now: recoveryNow, deliverAlertImpl: refuse });
  updateAmaCloserDispatchRecord(rootDir, identity(), current => ({ ...current,
    dispatchPhase: 'submitting', dispatchIdempotencyKey: 'ama-closer-smoke-expired', dispatchTimeoutMs: 600_000 }));
  const noLaunch = await reconcilePreReceiptIntent(rootDir, identity(), {
    readPullRequestStateImpl: async () => ({ state: 'OPEN' }),
    now: recoveryNow, readIntentReceiptImpl: () => ({ ok: true, rows: [] }),
    processKillImpl: () => { throw Object.assign(new Error('synthetic dead owner'), { code: 'ESRCH' }); },
    processExecFileSyncImpl: () => '99 Wed Dec 31 23:59:00 2025 synthetic-unrelated-process\n',
  });
  assert.equal(noLaunch.status, 'no-launch');
  assert.equal(noLaunch.record.reason, 'keyed-no-launch-proven');
  assert.equal(noLaunch.evidence.ok, true);
  assert.equal(noLaunch.evidence.rowCount, 0);
  assert.equal(readAmaCloserLease(rootDir, identity()).terminalOutcome, 'deferred');
  // CLOSERPENDINGDEAD-01: use only synthetic process observations. A child
  // carrying the key and unreadable ps retain the same pending owner; complete
  // death/absence proof releases it on the first pre-deadline poll.
  const deadIdentity = { ...identity(), prNumber: prNumber + 20 };
  const deadKey = 'ama-closer-smoke-dead-submitter';
  updateAmaCloserDispatchRecord(rootDir, deadIdentity, () => ({ ...deadIdentity,
    targetRemediationSha: headSha, state: 'dispatching', workerClass: 'hammer',
    dispatchPhase: 'submitting', dispatchIdempotencyKey: deadKey,
    lastAttemptedAt: liveNow, dispatchTimeoutMs: 2_700_000, retryCount: 1 }));
  acquireAmaCloserLease({ rootDir, ...deadIdentity, now: liveNow, watcherPid: 12345,
    captureProcessImpl: () => null });
  const deadOptions = { now: liveNow, readPullRequestStateImpl: async () => ({ state: 'OPEN' }),
    processKillImpl: () => { throw Object.assign(Error('synthetic dead'), { code: 'ESRCH' }); },
    readIntentReceiptImpl: () => ({ ok: true, rows: [] }) };
  assert.equal((await reconcilePreReceiptIntent(rootDir, deadIdentity, { ...deadOptions,
    processExecFileSyncImpl: () => `12346 Thu Oct 22 10:18:18 2026 hq dispatch\n--idempotency-key ${deadKey}\n`,
  })).status, 'unknown');
  assert.equal((await reconcilePreReceiptIntent(rootDir, deadIdentity, { ...deadOptions,
    processExecFileSyncImpl: () => { throw Error('synthetic unknown'); },
  })).status, 'unknown');
  const observedWatcher = await reconcilePreReceiptIntent(rootDir, deadIdentity, { ...deadOptions,
    processExecFileSyncImpl: () => '0 Thu Oct 22 10:18:18 2026 kernel_task\n12345 Thu Oct 22 10:18:18 2026 synthetic-watcher\n',
  });
  assert.equal(observedWatcher.status, 'unknown');
  assert.equal(observedWatcher.record.preReceiptReconciliation.processes.watcher.reason, 'watcher-identity-unverified');
  assert.equal(readAmaCloserLease(rootDir, deadIdentity).status, 'pending');
  const reclaimed = await reconcilePreReceiptIntent(rootDir, deadIdentity, { ...deadOptions,
    processExecFileSyncImpl: () => '0 Thu Oct 22 10:18:18 2026 kernel_task\n99 Thu Oct 22 10:18:18 2026 synthetic-process\nunrelated multiline argument\n',
  });
  assert.equal(reclaimed.status, 'no-launch');
  assert.equal(reclaimed.record.reason, 'dead-submitter-no-launch-proven');
  assert.equal(readAmaCloserLease(rootDir, deadIdentity).terminalOutcome, 'deferred');
  const legacyIdentity = { ...identity(), prNumber: prNumber + 2 };
  updateAmaCloserDispatchRecord(rootDir, legacyIdentity, () => ({ ...legacyIdentity,
    targetRemediationSha: legacyIdentity.headSha, workerClass: 'hammer', state: 'dispatching',
    lastAttemptedAt: recoveryNow, retryCount: 1 }));
  acquireAmaCloserLease({ rootDir, ...legacyIdentity, now: recoveryNow, watcherPid: 12345,
    captureProcessImpl: () => null });
  const legacyOptions = { now: recoveryNow,
    readPullRequestStateImpl: async () => ({ state: 'OPEN' }),
    processKillImpl: () => { throw Object.assign(new Error('synthetic dead owner'), { code: 'ESRCH' }); } };
  const legacyHeld = await reconcilePreReceiptIntent(rootDir, legacyIdentity, {
    ...legacyOptions, readLegacyIntentLaunchesImpl: () => ({ ok: false, reason: 'synthetic unreadable' }),
  });
  assert.equal(legacyHeld.status, 'unknown');
  const legacySettled = await reconcilePreReceiptIntent(rootDir, legacyIdentity, {
    ...legacyOptions, readLegacyIntentLaunchesImpl: () => ({ ok: true, rows: [] }),
  });
  assert.equal(legacySettled.status, 'no-launch');
  assert.equal(legacySettled.record.reason, 'legacy-no-launch-proven');
  assert.equal(legacySettled.record.preReceiptReconciliation.query.requestedAtOrAfter, recoveryNow);
  assert.equal(readAmaCloserLease(rootDir, legacyIdentity).terminalOutcome, 'deferred');
  const receiptIdentity = { ...identity(), prNumber: prNumber + 1 };
  updateAmaCloserDispatchRecord(rootDir, receiptIdentity, () => ({ ...receiptIdentity,
    reviewedSha: base, workerClass: 'hammer', state: 'dispatching',
    dispatchPhase: 'submitting', dispatchIdempotencyKey: 'ama-closer-smoke-receipt',
    lastAttemptedAt: recoveryNow, retryCount: 1 }));
  const recovered = await reconcilePreReceiptIntent(rootDir, receiptIdentity, {
    readPullRequestStateImpl: async () => ({ state: 'OPEN' }),
    now: recoveryNow, readIntentReceiptImpl: () => ({ ok: true, rows: [{
      idempotency_key: 'ama-closer-smoke-receipt', launch_request_id: 'lrq_smoke_recovered',
      ticket_ref: `AMA-PR-${receiptIdentity.prNumber}`, target_repo: repo,
    }] }),
  });
  assert.equal(recovered.status, 'receipt-recovered');
  assert.equal(recovered.record.launchRequestId, 'lrq_smoke_recovered');
  const terminalIdentity = { ...identity(), prNumber: prNumber + 2 };
  updateAmaCloserDispatchRecord(rootDir, terminalIdentity, () => ({ ...intent, ...terminalIdentity }));
  const { reconcileAmaCloserDispatches } = await import('../../src/ama/dispatch-closer.mjs');
  await reconcileAmaCloserDispatches(rootDir, {
    log: quiet,
    now: recoveryNow, readPullRequestStateImpl: async () => ({ state: 'CLOSED' }),
    readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'running' } }),
    readIntentReceiptImpl: refuse, deliverAlertImpl: refuse,
  });
  assert.equal(readAmaCloserDispatchRecord(rootDir, terminalIdentity).state, 'completed');
  await tick({ gateOverrides: { requiredChecks: [{ name: 'synthetic-ci', conclusion: 'FAILURE' }] } });
  assert.equal(store.merged, false);
  assert.equal(git('ls-remote', 'origin', 'refs/heads/main').split(/\s/)[0], base);
  evidence = { incompleteFinalRoundRequeued: true, finalRoundRedCiWithoutFindings: true, repairSelectionShared: true, completedFinalRoundPreserved: true, finalRoundStartingBaseProven: true, sameHeadParked: true, noFollowUpJob: true, exhaustedRounds: true,
    greenCeilingMovedHeadWake: true, ceilingTransitionOnce: true, originalReviewIdentityRetained: true,
    deadPendingOwnerReleased: true, livePendingOwnerWaits: true, ownershipLeavesLeaseIntact: true,
    foreignPendingOwnerUsesAgeOnly: true, numericLeaseClockAccepted: true,
    nativeFinalHammerWake: true, terminalIntentRetiredWithoutPage: true, inspectionPagedOnce: true, expiredKeyedIntentSettled: true, unresolvedIntentHoldsNoFleetCapacity: true,
    repairConclusions, generatedPromptSettled: true,
    refusedWakeTerminal: true, livePendingLeasePreserved: true, legacyLedgerSettlement: true,
    emptySameHeadVerdictRefused: true, unlaunchedPromptRemoved: true, merges: 0 };
} else if (scenario === 'refusals') {
  const { pendingExplicitReviewIntent, consumeExplicitReviewIntent, reconcileExplicitReviewIntents } =
    await import('../../src/explicit-review-intent.mjs');
  const intentRoot = join(rootDir, 'explicit-review-intents');
  let intentDb = openReviewStateDb(intentRoot);
  intentDb.transaction(() => ensureReviewStateSchema(intentDb))();
  intentDb.prepare(`INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,pr_state,
    review_status,revision_ref,reviewer_head_sha) VALUES (?,71,?,'claude','open','posted',?,?)`)
    .run(repo, new Date().toISOString(), headSha, headSha);
  const requestIntent = requestId => requestReviewRereview({ db: intentDb, rootDir: intentRoot, repo, prNumber: 71,
    targetRevisionRef: headSha, reason: 'retrigger-review: synthetic smoke',
    explicitReviewRequest: { requestId, actor: 'fixture-operator' } });
  assert.equal(requestIntent('smoke-first').triggered, true);
  intentDb.close();
  intentDb = openReviewStateDb(intentRoot);
  const getIntent = () => pendingExplicitReviewIntent(intentDb, { repo, prNumber: 71, headSha });
  const firstIntent = getIntent();
  assert.ok(firstIntent, 'intent survives restart');
  intentDb.prepare(`UPDATE reviewed_prs SET review_status='reviewing',
    reviewer_session_uuid='smoke-session',reviewer_head_sha=? WHERE pr_number=71`).run(headSha);
  assert.equal(consumeExplicitReviewIntent(intentDb, firstIntent, { headSha, sessionUuid: 'smoke-session' }), true);
  assert.equal(consumeExplicitReviewIntent(intentDb, firstIntent, { headSha, sessionUuid: 'smoke-session' }), false);
  intentDb.prepare("UPDATE reviewed_prs SET review_status='posted' WHERE pr_number=71").run();
  assert.equal(requestIntent('smoke-waiting').triggered, true);
  const waitingThreshold = getIntent().expires_at;
  let intentNotices = 0;
  const observeIntent = () => reconcileExplicitReviewIntents(intentDb, {
    repo, prNumber: 71, headSha, now: waitingThreshold,
    notify: async intent => { assert.equal(intent.state, 'pending'); assert.equal(intent.reason, null); intentNotices++; },
  });
  await observeIntent();
  await observeIntent();
  assert.equal(getIntent().state, 'pending', 'waiting threshold cannot expire an accepted request');
  assert.equal(intentNotices, 1, 'waiting notice is delivered once');
  await reconcileExplicitReviewIntents(intentDb, { repo, prNumber: 71, headSha: 'moved-head', now: waitingThreshold,
    notify: async intent => { assert.equal(intent.reason, 'head-changed'); intentNotices++; } });
  assert.equal(getIntent(), undefined);
  assert.equal(intentNotices, 2, 'head movement still produces a distinct refusal notice');
  intentDb.close();
  const { holdRemediationForCiInfrastructure, resumeCiInfrastructureRound, recoverInfrastructureCiStops } =
    await import('../../src/remediation-ci-infrastructure.mjs');
  const { isInfrastructureStop } = await import('../../src/ama/hammer-stop-hold.mjs');
  const { recoverInfrastructureChecks } = await import('../../src/ci-recovery.mjs');
  const { checkInfrastructureReason } = await import('../../src/ci-infrastructure.mjs');
  const ciRoot = join(rootDir, 'ci-infrastructure');
  const infraFailure = { name: 'synthetic-ci', state: 'FAILURE', steps: [] };
  const infraGate = { state: 'infrastructure', headSha, failedChecks: [infraFailure] };
  const greenGate = { state: 'green', headSha, rollup: [{ name: 'synthetic-ci', conclusion: 'SUCCESS' }] };
  assert.equal(checkInfrastructureReason({ ...infraFailure, output: { summary: 'billing worker not started' },
    steps: [{ conclusion: 'failure' }] }), null);
  let infraAttempt = 1, infraPosts = 0, infraPages = 0;
  const rerunArgs = { rootDir: ciRoot, repo, prNumber: 51, headSha,
    failedChecks: [{ ...infraFailure, detailsUrl: `https://github.com/${repo}/actions/runs/10/job/1` }],
    deliverAlertImpl: async () => { infraPages++; return { queued: true }; },
    execFileImpl: async (_bin, args) => {
      if (args.includes('POST')) { infraPosts++; return { stdout: '' }; }
      if (args[0] === 'pr') return { stdout: JSON.stringify({ state: 'OPEN', headRefOid: headSha }) };
      if (args[1].includes('/jobs?')) return { stdout: JSON.stringify({ jobs: [{ id: 1,
        head_sha: headSha, conclusion: 'failure', steps: [], annotations: [{ message: 'The job was not started because an Actions budget is preventing further use.' }] }] }) };
      return { stdout: JSON.stringify({ head_sha: headSha, status: 'completed', conclusion: 'failure', run_attempt: infraAttempt }) };
    } };
  await recoverInfrastructureChecks(rerunArgs); await recoverInfrastructureChecks(rerunArgs);
  assert.equal(infraPosts, 1);
  infraAttempt = 2;
  await recoverInfrastructureChecks(rerunArgs); await recoverInfrastructureChecks(rerunArgs);
  assert.equal(infraPosts, 1); assert.equal(infraPages, 1);

  const { recordHammerCiStop } = await import('../../src/ama/hammer-ci-stop.mjs');
  const { releaseRecoveredCiInfrastructureOwner } = await import('../../src/ama/dispatch-closer.mjs');
  const { closureOwnerShadowEvidence } = await import('../../src/pr-next-action-consumer.mjs');
  const capacityIdentity = { repo, prNumber: 52, headSha };
  const capacityLaunch = 'lrq_synthetic-capacity';
  const capacityStop = await recordHammerCiStop({ repo, prNumber: 52,
    pr: { state: 'OPEN', headRefOid: headSha, statusCheckRollup: [infraFailure] },
    env: { HAM_HQ_ROOT: ciRoot, HQ_LAUNCH_REQUEST_ID: capacityLaunch } });
  assert.equal(capacityStop.reason, 'ci-infrastructure');
  acquireAmaCloserLease({ rootDir: ciRoot, ...capacityIdentity });
  updateAmaCloserLease({ rootDir: ciRoot, ...capacityIdentity, status: 'dispatched', lrqId: capacityLaunch });
  updateAmaCloserDispatchRecord(ciRoot, capacityIdentity, () => ({ ...capacityIdentity,
    state: 'dispatched', launchRequestId: capacityLaunch }));
  assert.equal(await releaseRecoveredCiInfrastructureOwner({ rootDir: ciRoot, hqRoot: ciRoot, repo, prNumber: 52,
    prMetadata: { isOpen: true, headSha, statusCheckRollup: greenGate.rollup }, logger: { log() {} },
    readLaunchImpl: async () => ({ ok: true,
      row: { status: 'blocked_needs_decision', launch_request_id: capacityLaunch }, retryChain: [] }) }), true);
  assert.equal(readAmaCloserLease(ciRoot, capacityIdentity), null);
  const recoveredOwner = closureOwnerShadowEvidence({ currentHead: headSha, lease: null,
    launchRecord: readAmaCloserDispatchRecord(ciRoot, capacityIdentity), roundsLeft: false,
    reviewState: { verdict: 'approved', headSha, blockingFindingState: 'known', blockingFindingCount: 0,
      nonBlockingFindingState: 'known', nonBlockingFindingCount: 0 } },
    { rootDir: ciRoot, subjectKey: `${repo}#52`, autonomousMergeExecutionEnabled: true,
      candidate: { headSha, prState: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', labels: [] }, checksRollup: greenGate.rollup });
  assert.equal(nextAction(deriveNextActionSnapshot(recoveredOwner)).row, 'R15-daemon');

  const ciJob = buildFollowUpJob({ repo, prNumber: 51, revisionRef: headSha, reviewBody: '## Verdict\nRequest changes' });
  ciJob.status = 'in_progress';
  ciJob.remediationPlan.currentRound = 1;
  ciJob.remediationWorker = { state: 'completed', model: 'codex' };
  const ciPath = join(ciRoot, 'data/follow-up-jobs/in-progress', ciJob.jobId + '.json');
  mkdirSync(dirname(ciPath), { recursive: true });
  writeFollowUpJob(ciPath, ciJob);
  const ciWait = holdRemediationForCiInfrastructure({ rootDir: ciRoot, jobPath: ciPath,
    ciGate: infraGate, now: '2026-01-01T00:00:00Z' });
  assert.equal(ciWait.action, 'active');
  assert.equal(isInfrastructureStop({ reason: 'ci-not-green', failedChecks: [infraFailure] }), true);
  assert.equal(isInfrastructureStop({ reason: 'ci-not-green',
    failedChecks: [{ ...infraFailure, steps: [{ conclusion: 'failure' }] }] }), false);
  const ciResume = await resumeCiInfrastructureRound({ rootDir: ciRoot, jobPath: ciPath,
    ciGate: greenGate, now: '2026-01-01T00:05:00Z' });
  assert.equal(ciResume.job.remediationPlan.currentRound, 0);
  for (const status of ['failed', 'stopped', 'max-rounds-reached']) {
    const recoveryRoot = join(ciRoot, status);
    const bucket = status === 'max-rounds-reached' ? 'stopped' : status;
    const stopped = { ...ciJob, status: bucket, failure: { code: 'ci-failed', ciGate: infraGate },
      remediationPlan: { ...ciJob.remediationPlan, stop: { code: status === 'max-rounds-reached' ? status : 'ci-failed', reason: 'Synthetic CI failure.' } } };
    const stoppedPath = join(recoveryRoot, 'data/follow-up-jobs', bucket, stopped.jobId + '.json');
    mkdirSync(dirname(stoppedPath), { recursive: true }); writeFollowUpJob(stoppedPath, stopped);
    assert.equal((await recoverInfrastructureCiStops({ rootDir: recoveryRoot, repo, prNumber: 51,
      headSha, ciGate: greenGate, now: '2026-01-01T00:05:00Z' })).length, status === 'max-rounds-reached' ? 0 : 1);
  }

  const { loadAwareTimeoutMs, loadAwareTimeoutSeconds, MAX_TIMER_DELAY_MS } = await import('../../src/load-aware-timeout.mjs');
  const { buildSafePollOnce, computeWorkloadAwarePollDeadlineMs, MAX_POLL_DEADLINE_MS } = await import('../../src/watcher-poll-guard.mjs');
  const loaded = { enabled: true, maxMultiplier: 5, loadAvg1m: 3, cpuCount: 1, cpuBusyPercent: 100 };
  const reviewerTimeoutMs = loadAwareTimeoutMs(20 * 60_000, { ...loaded, maxMs: Infinity });
  assert.equal(reviewerTimeoutMs, 20 * 60_000 * 5);
  assert.equal(computeWorkloadAwarePollDeadlineMs({ activeRepoCount: 20, reviewerTimeoutMs }), MAX_POLL_DEADLINE_MS);
  assert.equal((await buildSafePollOnce({ pollOnceImpl: async () => {},
    deadlineMs: () => computeWorkloadAwarePollDeadlineMs({ activeRepoCount: 20, reviewerTimeoutMs }), log: quiet })()).ok, true);
  assert.equal(loadAwareTimeoutMs(1e12, { ...loaded, maxMs: Infinity }), MAX_TIMER_DELAY_MS);
  assert.ok(loadAwareTimeoutSeconds(1e12, { ...loaded, maxSeconds: Infinity }) * 1000 <= MAX_TIMER_DELAY_MS);
  const { amaAuditFilePath, writeAmaAuditEntry } = await import('../../src/ama/audit.mjs');
  const { evaluateHammerStopHold, readHammerStopForHead } = await import('../../src/ama/hammer-stop-hold.mjs');
  const holdIdentity = { rootDir, hqRoot: join(rootDir, 'hq'), repo, prNumber: prNumber + 2, headSha };
  const holdArgs = { ...holdIdentity, logger: quiet,
    prMetadata: { prNumber: holdIdentity.prNumber, headSha, isOpen: true, isDraft: false,
      labels: [], mergeableState: 'MERGEABLE', statusCheckRollup: [{ name: 'synthetic-ci', conclusion: 'SUCCESS' }] },
    reviewState: { headSha, verdict: 'approved', riskClass: 'low', remediationPending: false } };
  writeAmaAuditEntry({ ...holdIdentity, now: '2026-01-01T00:00:00Z', attempt: {
    outcome: 'failed-without-merge', reason: 'verdict-not-eligible', head: headSha, attemptPhase: 'hammer-close' } });
  let refusalPages = 0;
  assert.equal((await evaluateHammerStopHold({ ...holdArgs,
    deliverAlertImpl: async () => { refusalPages++; } })).action, 'hold');
  writeAmaAuditEntry({ ...holdIdentity, now: '2026-01-01T00:01:00Z', attempt: {
    outcome: 'failed-without-merge', reason: 'missing-dispatch-phase-scripts', head: headSha, attemptPhase: 'hammer-close' } });
  assert.deepEqual(readHammerStopForHead(holdIdentity).refusal.reasons, ['verdict-not-eligible']);
  // Even truncated audit history must retain the persisted refusal before recovery.
  const auditPath = amaAuditFilePath(holdIdentity.hqRoot, repo, holdIdentity.prNumber, headSha);
  const audit = JSON.parse(readFileSync(auditPath, 'utf8'));
  audit.attempts = audit.attempts.slice(-1);
  writeFileSync(auditPath, JSON.stringify(audit));
  const packagingHold = await maybeDispatchAmaCloser({ ...holdArgs,
    cfg: { enabled: true, workerClass: 'hammer' }, options: {},
    dispatchContext: { ...holdIdentity, reviewedSha: headSha, orphanRecovery: { ownerProof: true, headSha } },
    execFileImpl: refuse, deliverAlertImpl: refuse, readLaunchRequestStatusImpl: refuse });
  assert.equal(packagingHold.reason, 'hammer-stop-awaiting-input-change');
  assert.equal(packagingHold.skipMergeAgent, true);
  assert.equal(packagingHold.hammerStop.paged, true);
  assert.equal(refusalPages, 1);
  const deploymentRelease = await evaluateHammerStopHold({ ...holdArgs,
    reviewServiceRevision: 'synthetic-deployment-B', deliverAlertImpl: refuse });
  assert.deepEqual(deploymentRelease.changed, ['gate-revision-change']);
  assert.equal((await evaluateHammerStopHold({ ...holdArgs,
    reviewServiceRevision: 'synthetic-deployment-B', deliverAlertImpl: refuse })).action, 'none',
  'retired packaging-only history cannot manufacture another release');
  const { evaluateCloserHoldsForPoll } = await import('../../src/ama/closer-hold-records.mjs');
  const legacyArgs = { ...holdArgs, prNumber: prNumber + 3, reviewServiceRevision: null };
  writeAmaAuditEntry({ ...legacyArgs, now: '2026-01-01T00:02:00Z', attempt: {
    outcome: 'failed-without-merge', reason: 'verdict-not-eligible', head: headSha, reviewServiceRevision: null } });
  assert.equal((await evaluateHammerStopHold(legacyArgs)).action, 'hold');
  const legacyPath = join(rootDir, 'data/follow-up-jobs/hammer-stop-hold',
    `${repo.replace(/[^A-Za-z0-9._-]/g, '-')}-pr-${legacyArgs.prNumber}.json`);
  const legacyDoc = JSON.parse(readFileSync(legacyPath, 'utf8'));
  const legacyEntry = legacyDoc.heads[headSha];
  assert.equal(legacyEntry.holdVersion, 1);
  // Reproduce a version-1 record written with unavailable provenance.
  legacyEntry.gateRevision = { serviceRevision: null, predicateVersion: null };
  legacyEntry.awaits = legacyEntry.awaits.filter(p => p.kind !== 'gate-revision-change');
  writeFileSync(legacyPath, JSON.stringify(legacyDoc));
  const sweepArgs = { ...legacyArgs, subjects: [{ ...legacyArgs, holdMetadata: legacyArgs.prMetadata }] };
  await evaluateCloserHoldsForPoll({ ...sweepArgs, reviewServiceRevision: 'synthetic-deployment-A' });
  const anchoredLegacy = JSON.parse(readFileSync(legacyPath, 'utf8')).heads[headSha];
  assert.equal(anchoredLegacy.gateRevision.serviceRevision, 'synthetic-deployment-A');
  assert.equal(anchoredLegacy.releasedAt, undefined);
  assert.equal(anchoredLegacy.deadline, legacyEntry.deadline);
  await evaluateCloserHoldsForPoll({ ...sweepArgs, reviewServiceRevision: 'synthetic-deployment-B' });
  assert.deepEqual(JSON.parse(readFileSync(legacyPath, 'utf8')).heads[headSha].releasedBy, ['gate-revision-change']);
  const { runDaemonCleanMergeAttempt } = await import('../../src/daemon-clean-merge.mjs');
  const haltDirectory = join(rootDir, 'hq', 'control', 'halt');
  mkdirSync(haltDirectory, { recursive: true });
  const recoveryArgs = { env: { HQ_ROOT: join(rootDir, 'hq') }, execFileImpl: refuse };
  for (const [name, reason] of [['active.json', 'fleet-stop-active'], ['merge-kill.json', 'fleet-stop-merge-kill']]) {
    const latch = join(haltDirectory, name);
    writeFileSync(latch, '', { mode: 0o600 });
    assert.equal((await runDaemonCleanMergeAttempt(recoveryArgs)).reason, reason);
    rmSync(latch);
    assert.equal((await runDaemonCleanMergeAttempt(recoveryArgs)).reason, 'daemon-inputs-missing');
  }
  acquireAmaCloserLease({ ...identity(), now: '2000-01-01T00:00:00Z' });
  updateAmaCloserLease({ ...identity(), status: 'dispatched', lrqId: 'stale-synthetic', now: '2000-01-01T00:00:00Z' });
  assert.equal(isHeldAmaCloserLease(rootDir, identity()), false);
  assert.equal(acquireAmaCloserLease(identity()).acquired, false, 'expiry alone cannot authorize lease theft');

  let pages = 0;
  for (const now of [0, 1800001, 1800002]) await observeClosureWait({ ...identity(), now, reason: 'synthetic-stale-lease', pageImpl: async () => { pages++; } });
  assert.equal(pages, 1);
  const finalWait = { ...identity(), waitClass: 'final-round', env: {},
    reason: 'in-flight:synthetic-closer', launchAlive: true, pageImpl: async text => {
      assert.match(text, /still running after \d+ minutes/);
      assert.doesNotMatch(text, /exhausted/);
      pages++;
    } };
  await observeClosureWait({ ...finalWait, now: 0, startedAt: 0 });
  assert.equal((await observeClosureWait({ ...finalWait, now: 40 * 60_000, startedAt: 20 * 60_000 })).exhausted, false);
  assert.equal(pages, 1, 'a closer launched twenty minutes ago must not page');
  assert.equal((await observeClosureWait({ ...finalWait, now: 55 * 60_000, startedAt: 20 * 60_000 })).exhausted, true);
  assert.equal(pages, 2, 'unchanged launch progress must still expire');
  const skewedWait = { ...finalWait, prNumber: prNumber + 100, startedAt: 24 * 60 * 60_000 };
  for (const now of [0, 10, 20, 30, 31]) {
    const wait = await observeClosureWait({ ...skewedWait, now: now * 60_000 });
    assert.equal(wait.startedAt, 0, 'future timestamps cannot turn polling into progress');
    assert.equal(wait.exhausted, now >= 30);
  }
  assert.equal(pages, 3, 'future-dated progress still pages once at the original deadline');
  const { createAmaHammerBackgroundQueue, amaHammerBackgroundProgress } = await import('../../src/ama-hammer-background-dispatch.mjs');
  for (const dispatched of [true, false]) {
    let clock = 0, finish, launchPages = 0;
    const wait = { ...finalWait, prNumber: prNumber + (dispatched ? 101 : 102),
      pageImpl: async () => { launchPages++; } };
    await observeClosureWait({ ...wait, now: clock });
    clock = 40 * 60_000;
    const queue = createAmaHammerBackgroundQueue({ nowMs: () => clock });
    const entry = queue.submit({ key: `${repo}#${wait.prNumber}@${headSha}`,
      run: () => new Promise(resolve => { finish = resolve; }) });
    const progress = amaHammerBackgroundProgress(entry, clock);
    const launchAt = Date.parse(progress.closerProgressAt);
    assert.equal((await observeClosureWait({ ...wait, now: clock,
      launchWait: { startedAt: launchAt, boundMs: progress.closerLaunchBoundMs } })).exhausted, false);
    clock += 200_000;
    finish({ dispatched, reason: dispatched ? 'dispatched' : 'ci-not-green' });
    await queue.drain();
    const settled = queue.takeSettled(entry.key).result;
    await observeClosureWait({ ...wait, now: clock, reason: settled.reason,
      ...(dispatched ? { startedAt: Date.parse(settled.closerProgressAt) } : {}) });
    // Reopen without launch evidence: only successful settlement persists credit.
    const persisted = await observeClosureWait({ ...wait, now: clock });
    assert.equal(persisted.startedAt, dispatched ? launchAt : 0);
    assert.equal(persisted.exhausted, !dispatched);
    assert.equal(launchPages, dispatched ? 0 : 1);
    assert.equal((await observeClosureWait({ ...wait, now: launchAt + 30 * 60_000 })).exhausted, true);
    assert.equal(launchPages, 1, 'fixed launch progress preserves one exhaustion receipt');
  }
  const signed = { author: 'synthetic-app', committer: 'web-flow', commit: { verification: { verified: true, reason: 'valid' } } };
  assert.equal(fleetCommitIdentityMatches(signed, ['synthetic-app']), true);
  assert.equal(fleetCommitIdentityMatches({ ...signed, commit: { verification: { verified: false, reason: 'unsigned' } } }, ['synthetic-app']), false);
  const created = createFollowUpJob({ branch: 'fixture/remediation', ...identity(), revisionRef: headSha, reviewerModel: 'gemini', reviewBody: cleanBody.replace('Approved', 'Request changes'), changedFiles: ['fixture.txt'] });
  created.job.singleReview = { applied: true }; created.job.remediationPlan.currentRound = created.job.remediationPlan.maxRounds;
  writeFollowUpJob(created.jobPath, created.job);
  const result = await consumeNextFollowUpJob(drain);
  assert.equal(result.reason, 'max-rounds-reached'); assert.equal(result.job.status, 'stopped');
  createFollowUpJob({ branch: 'fixture/remediation', ...identity(), prNumber: prNumber + 1, revisionRef: headSha, reviewerModel: 'gemini',
    reviewBody: '## Blocking issues\n- **[live_pack_cross_edit] Live pack** — operator waiver needed.\n## Verdict\nRequest changes' });
  let holdPages = 0, holdComments = 0;
  const held = await consumeNextFollowUpJob({ ...drain,
    resolvePRLifecycleImpl: async () => ({ prState: 'open', headSha, source: 'live' }),
    deliverAlertImpl: async () => { holdPages++; },
    postCommentImpl: async () => { holdComments++; return { posted: true }; } });
  assert.equal(held.reason, 'operator-label-required:live-pack-edit-approved');
  assert.equal(held.job.status, 'stopped'); assert.equal(held.job.remediationWorker.state, 'never-spawned');
  assert.equal(holdPages, 1); assert.equal(holdComments, 1);
  await tick({ runMerge: async () => { throw new Error('GH013: Repository rule violations: commits must have verified signatures'); } });
  assert.equal(store.merged, false, 'required signed commits are enforced by fake GitHub');
  assert.equal(git('ls-remote', 'origin', 'refs/heads/main').split(/\s/)[0], base);
  await tick({ gateOverrides: { candidateHead: 'a'.repeat(40) } }); assert.equal(store.merged, false);
  evidence = { ciCapacityDecisionRetired: true, ciCapacityCloserRearmed: true, ciInfrastructureRerunOnce: true, ciInfrastructureRepeatedBlockPaged: true, maxRoundsRefundRefused: true, ciInfrastructureWaitUncharged: true, ciInfrastructureStopRecovered: true, realCiFailureRetained: true, packagingPreservesRefusal: true, ownerlessRefusalFenced: true, refusalPages,
    fleetStopRefused: true, fleetStopReasons: ['fleet-stop-active', 'fleet-stop-merge-kill'], fileResumeObserved: true, staleLeaseRefused: true, pages, signedIdentityRequired: true, signedCommitPolicyRefused: true,
    exhaustedStop: result.reason, operatorLabelStop: held.reason, holdPages, holdComments, staleHeadRefused: true };
} else throw new Error('unknown scenario');
console.log(JSON.stringify({ ok: true, ...evidence }));
