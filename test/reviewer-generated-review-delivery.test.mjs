// REVPOSTSTALL-01: a completed review followed by a non-settling pre-post side
// call must be bounded, preserved with its exact binding and redelivered without
// rerunning the model, and never published late by the stalled process.
import './helpers/review-cli-resolver-fixture.mjs';
import './helpers/registry-session-fixture.mjs';
import './helpers/dispatch-files-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DELIVERY_DEADLINE_MAX_MS,
  DELIVERY_DEADLINE_NOMINAL_MS,
  PROCESS_DEADLINE_MARGIN_MS,
  REDELIVERY_TOKEN_USAGE_SOURCE,
  createGeneratedReviewDelivery,
  hasGeneratedReviewHygieneHold,
  resolveDeliveryDeadlineMs,
} from '../src/reviewer-generated-review-delivery.mjs';
import { createRateLimitThrottle } from '../src/rate-limit-throttle.mjs';
import { writeFileAtomic } from '../src/atomic-write.mjs';
import { reviewerSignalAwareFailureClass } from '../src/adapters/reviewer-runtime/cli-direct/index.mjs';
import { createGeminiReviewerProcessDeadline } from '../src/reviewer-process-deadline.mjs';
import { __test__ as reviewerTest } from '../src/reviewer.mjs';
import { reviewAgyOversizedInChunks } from '../src/reviewer-harness.mjs';
import { buildReviewCommentBody } from '../src/review-comment-body.mjs';
import { groundBlockingFindingsAtHead } from '../src/review-head-grounding.mjs';
import { FACTORY_CUSTODY_HOLD_FAILURE_CLASS, reviewerPostFailureExitCode, PUBLIC_HYGIENE_HOLD_FAILURE_CLASS } from '../src/reviewer-outcomes.mjs';
import { settleReviewerAttempt } from '../src/reviewer-spawn-settle.mjs';
import { ensureReviewStateSchema } from '../src/review-state.mjs';
import { prepareReleaseReviewerClaim } from '../src/review-state-statements.mjs';
import { reconcileReviewerSessions } from '../src/reviewer-reattach.mjs';
import { recoverReviewerRunRecords } from '../src/adapters/reviewer-runtime/index.mjs';
import { writeReviewerRunRecord } from '../src/adapters/reviewer-runtime/run-state.mjs';
import { reapRunningPassTimeouts } from '../src/reviewer-pass-reaper.mjs';
import { infraRecoverableFailureClass, unknownReviewerCommandFailureClass, reviewPopulationFailureClass } from '../src/reviewer-failure-classification.mjs';
import { pickAdversarialGateStatus } from '../src/adversarial-gate-status.mjs';
import { buildReviewerAttribution } from '../src/reviewer-attribution.mjs';

const HEAD = 'b2c5172002a3f090d6e97f062ef35b4f5ddd7ecc';
const OTHER_HEAD = '1a5e19f8aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ORIGIN_SESSION = 'd47f5fa2-ef72-4246-88ae-9abdc967d953';
const RETRY_SESSION = '0b6e2d1c-1111-4222-8333-944455556666';
const DIFF = 'diff --git a/x b/x\n+one\n';
const RAW_REVIEW = '## Summary\nLooks fine.\n\n## Verdict\nComment only\n';
const ATTRIBUTION = {
  version: 1, identity: 'gemini-reviewer', family: 'gemini', reviewerSubject: 'gemini-reviewer-lacey',
  tokenAccountId: null, brokerProvider: null, holderRef: 'holder-a', selectionReason: null,
  evidenceGeneration: null, attemptRef: 'attempt-a', leaseRef: null, leaseGeneration: null,
};

function tempRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'revpoststall-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function manualTimers() {
  const timers = [];
  return {
    timers,
    setTimeoutImpl(fn, ms) { const timer = { fn, ms, cleared: false, unref() {} }; timers.push(timer); return timer; },
    clearTimeoutImpl(timer) { if (timer) timer.cleared = true; },
    fire() { const live = timers.filter((timer) => !timer.cleared); for (const timer of live) { timer.cleared = true; timer.fn(); } },
  };
}

function captureLog() {
  const lines = { log: [], warn: [], error: [] };
  return {
    lines,
    log: { log: (line) => lines.log.push(String(line)), warn: (line) => lines.warn.push(String(line)), error: (line) => lines.error.push(String(line)) },
  };
}

function delivery(rootDir, overrides = {}, { timers = manualTimers(), log = captureLog().log, exits = [] } = {}) {
  let clock = Date.parse('2026-11-03T07:30:35.000Z');
  const instance = createGeneratedReviewDelivery({
    rootDir,
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 1700,
    headSha: HEAD,
    passKind: 'first-pass',
    reviewerModel: 'gemini',
    botTokenEnv: 'GH_GEMINI_REVIEWER_TOKEN',
    reviewAttemptNumber: 1,
    promptStage: 'first',
    verdictOnly: false,
    diff: DIFF,
    sessionUuid: ORIGIN_SESSION,
    reviewDbAttemptNumber: 1,
    env: { ADVERSARIAL_REVIEW_DELIVERY_DEADLINE_MS: '600000' },
    log,
    now: () => (clock += 1000),
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
    exitImpl: (code) => exits.push(code),
    ...overrides,
  });
  return instance;
}

function records(rootDir) {
  const dir = join(rootDir, 'data', 'reviewer-generated-reviews');
  return readdirSync(dir).filter((name) => name.endsWith('.json'))
    .map((name) => ({ name, record: JSON.parse(readFileSync(join(dir, name), 'utf8')) }));
}

function preserveOriginal(rootDir, options) {
  const original = delivery(rootDir, {}, options);
  assert.equal(original.readReusable(), null);
  assert.equal(original.preserve({
    rawReviewText: RAW_REVIEW,
    dispatch: { reviewText: RAW_REVIEW, needsSanitize: false, chunked: false, elisions: [] },
    execution: { model: 'gemini-3.8-flash', runtime: 'antigravity' },
    reviewerAttribution: ATTRIBUTION,
  }), true);
  return original;
}

for (const [scenario, { secondScanClean = false, redeliver = false, missingPgid = false, currentHead = HEAD, overdue = false, postKillProbeFailure = false, diesOn = 'SIGTERM', staleSnapshot = false }] of [
  ['uses the rescanned rendering', { secondScanClean: true }],
  ['retains exact-head custody after a second refusal', {}],
  ['redelivers the retained review after the full scanner is available', { redeliver: true }],
  ['settles a held claim without a recorded PGID', { missingPgid: true }],
  ['settles a held claim without a recorded PGID or a reported head', { missingPgid: true, currentHead: null }],
  ['preserves a recorded PGID claim when the head is unknown', { currentHead: null }],
  ['releases a held claim when the head moves', { currentHead: OTHER_HEAD }],
  ['releases a held claim without a recorded PGID when the head moves', { missingPgid: true, currentHead: OTHER_HEAD }],
  ['retains a newer held claim when the old snapshot loses the release CAS', { missingPgid: true, currentHead: OTHER_HEAD, staleSnapshot: true }],
  ['settles a held claim after stopping an overdue reviewer', { overdue: true }],
  ['escalates an overdue held reviewer to SIGKILL', { overdue: true, diesOn: 'SIGKILL' }],
  ['keeps an overdue held reviewer sticky when it survives both signals', { overdue: true, diesOn: null }],
  ['retains exact-head custody after a post-kill refusal', { overdue: true, postKillProbeFailure: true }],
]) {
  test(`chunked review publication ${scenario}`, async (t) => {
    const rootDir = tempRoot(t);
    const fixtureRepo = 'laceyenterprises/demo';
    const botTokenEnv = 'GH_CODEX_REVIEWER_TOKEN';
    const priorToken = process.env[botTokenEnv];
    process.env[botTokenEnv] = 'ghp_fixture';
    t.after(() => {
      if (priorToken === undefined) delete process.env[botTokenEnv];
      else process.env[botTokenEnv] = priorToken;
    });
    const citation = ' (see ticket EXAMPLE-123)';
    const review = [
      '## Summary', 'Reviewed message parsing.', '',
      '## Blocking issues',
      '- **Empty messages are accepted**',
      '  - **File:** `message.js`',
      '  - **Lines:** `1`',
      `  - **Problem:** Input or state: an empty message; Wrong outcome: \`acceptEmpty()\` accepts it${citation}.`,
      '  - **Why it matters:** An empty message reaches the sender.',
      '  - **Recommended fix:** Reject empty input.',
      '', '## Non-blocking issues', '- **The parser name is ambiguous**',
      '  - **File:** `message.js`',
      '  - **Lines:** `2`',
      '  - **Problem:** The helper name omits its parsing role.',
      '  - **Why it matters:** Callers may mistake the helper for a validator.',
      '  - **Recommended fix:** Name it `parseMessage`.',
      '', '## Suggested fixes', '- None.',
      '', '## Verdict', 'Request changes',
    ].join('\n');
    const largeDiff = '+message validation\n'.repeat(55_000);
    let chunks = 0;
    const chunked = await reviewAgyOversizedInChunks(largeDiff, '', {
      reviewerModel: 'codex', maxBytes: 250_000,
      dispatchReviewerModelImpl: async () => ({
        reviewText: ++chunks === 1 ? review : RAW_REVIEW,
      }),
    });
    assert.ok(chunks > 1);
    assert.equal(chunked.chunked, true);
    const { lines, log } = captureLog();
    const producer = { repo: fixtureRepo, botTokenEnv, reviewerModel: 'codex', diff: largeDiff };
    const attribution = buildReviewerAttribution({
      reviewerModel: 'codex', reviewerAccountReceipt: { lease: { request_id: 'fixture-attempt' } },
    });
    const generated = delivery(rootDir, producer, { log });
    assert.equal(generated.preserve({
      rawReviewText: chunked.reviewText, dispatch: chunked, reviewerAttribution: attribution,
    }), true);
    const guard = generated.armDeliveryDeadline();
    const ground = text => groundBlockingFindingsAtHead(text, {
      repo: fixtureRepo, headSha: HEAD, requireEvidence: true, log,
      fetchFileAtRefImpl: async (_repo, path, head) => {
        assert.deepEqual([path, head], ['message.js', HEAD]);
        return 'acceptEmpty();\n';
      },
    });
    const grounded = await ground(chunked.reviewText);
    assert.equal(grounded.grounding.demoted.length, 0);
    const reviewBody = buildReviewCommentBody({ reviewText: grounded.reviewText, publicHygiene: true });
    assert.match(reviewBody, /## Verdict\nRequest changes/);
    const scans = [];
    const alerts = [];
    const writes = [];
    const captures = [];
    const attestations = [];
    const postReview = (options = {}) => reviewerTest.postGitHubReviewWithCapture({
      rootDir, repo: fixtureRepo, prNumber: 1700, attemptNumber: 1, reviewerModel: 'codex',
      botTokenEnv, reviewerHeadSha: HEAD, currentHeadSha: HEAD, passKind: 'first-pass',
      reviewerAttribution: attribution, reviewBody, log,
      hygieneOptions: {
        getConfigImpl: () => [fixtureRepo],
        async execFileImpl(_cmd, args) {
          const text = readFileSync(args[5], 'utf8');
          scans.push(text);
          if (scans.length % 2 === 0) {
            if (secondScanClean || (redeliver && scans.length === 4)) return { stdout: '{"status":"clean"}' };
            if (redeliver) throw new Error('synthetic scanner unavailable');
          }
          const needle = scans.length % 2 === 1 ? citation : '`acceptEmpty()`';
          const line = text.split('\n').findIndex(value => value.includes(needle)) + 1;
          assert.ok(line > 0);
          throw Object.assign(new Error('synthetic scanner refusal'), {
            code: 1, stdout: JSON.stringify({ status: 'hit', kind: 'text', line, rule: 2 }),
          });
        },
        deliverAlertImpl: async (...args) => alerts.push(args),
      },
      onPublicHygieneHold: guard.holdPublicHygiene,
      onBeforeReviewWrite: guard.markWriteStarted,
      findCapturedReviewerBodyImpl: () => null,
      findPendingReviewerBodyCaptureImpl: () => null,
      prepareReviewWrite: async () => assert.equal(scans.length, redeliver ? 4 : 2),
      execFileImpl: async (_cmd, _args, options) => {
        writes.push(JSON.parse(options.input));
        return { stdout: JSON.stringify({ id: 42, commit_id: HEAD }) };
      },
      captureReviewerBodyAfterPostImpl: async (_root, value) => captures.push(value),
      emitReviewedAttestationImpl: async value => attestations.push(value),
      ...options,
    });
    const post = postReview();
    if (secondScanClean) {
      assert.deepEqual(await post, { reviewBody: reviewBody.replace(citation, '') });
      assert.deepEqual(writes, [{ body: scans[1], event: 'REQUEST_CHANGES', commit_id: HEAD }]);
      assert.equal(captures[0].reviewBody, scans[1]);
      assert.equal(attestations[0].reviewBody, scans[1]);
      assert.equal(attestations[0].headSha, HEAD);
      assert.equal(alerts.length, 0);
      guard.delivered();
    } else {
      await assert.rejects(post, error => {
        const exit = reviewerPostFailureExitCode(error);
        const failureClass = reviewerSignalAwareFailureClass(error, error.message, exit);
        assert.equal(failureClass, PUBLIC_HYGIENE_HOLD_FAILURE_CLASS);
        const claim = [];
        const result = settleReviewerAttempt({
          repoPath: fixtureRepo, prNumber: 1700, result: { ok: false, failureClass },
          reviewerHeadSha: HEAD, reviewerSessionUuid: ORIGIN_SESSION,
          statements: { markClaimFailed: { run(...args) { claim.push(args); return { changes: 1 }; } } }, log,
        });
        assert.deepEqual(result, { posted: false, reason: failureClass });
        assert.deepEqual(claim[0].slice(2), [fixtureRepo, 1700, HEAD, ORIGIN_SESSION]);
        const row = { review_status: 'failed', failure_message: claim[0][1] };
        assert.equal(infraRecoverableFailureClass(row), null);
        assert.equal(unknownReviewerCommandFailureClass(row), null);
        assert.equal(reviewPopulationFailureClass(row), null);
        return error.code === 'PUBLIC_HYGIENE_HOLD';
      });
      assert.deepEqual([writes, captures, attestations], [[], [], []]);
      const [{ record }] = records(rootDir);
      assert.equal(record.headSha, HEAD);
      assert.equal(record.chunked, true);
      assert.equal(record.deliveryState, 'pending-delivery');
      assert.equal(record.publicHygieneHold.reviewBody, scans[1]);
      assert.equal(record.publicHygieneHold.recoveryReason,
        redeliver ? 'clean-scan-unconfirmed' : 'safe-rendering-unproven');
      assert.equal(alerts[0][1].payload.headSha, HEAD);
      assert.ok(alerts[0][1].payload.record);
      assert.doesNotMatch(JSON.stringify({ alerts, lines }), /acceptEmpty|EXAMPLE-123/);
      const binding = { repo: fixtureRepo, prNumber: 1700, headSha: HEAD, sessionUuid: ORIGIN_SESSION };
      assert.equal(hasGeneratedReviewHygieneHold(rootDir, { ...binding, headSha: OTHER_HEAD }), false);
      assert.equal(hasGeneratedReviewHygieneHold(rootDir, { ...binding, sessionUuid: RETRY_SESSION }), false);

      // The watcher missed the reviewer's exit. Exercise the competing
      // recovery paths against the real claim and the scanner's saved hold.
      const db = new Database(':memory:');
      t.after(() => db.close());
      ensureReviewStateSchema(db);
      const startedAt = '2026-11-03T07:30:00.000Z';
      const recoveredAt = new Date('2026-11-03T12:00:00.000Z');
      db.prepare(`INSERT INTO reviewed_prs
        (repo, pr_number, reviewed_at, reviewer, pr_state, review_status, reviewer_head_sha,
         reviewer_session_uuid, reviewer_pgid, reviewer_started_at, reviewer_lease_expires_at, reviewer_timeout_ms)
        VALUES (?, 1700, ?, 'codex', 'open', 'reviewing', ?, ?, ?, ?, ?, ?)`)
        .run(fixtureRepo, startedAt, HEAD, ORIGIN_SESSION, missingPgid ? null : 4242, startedAt, startedAt,
          overdue ? 20 * 60 * 1000 : null);
      db.prepare(`INSERT INTO reviewer_passes
        (repo, pr_number, attempt_number, pass_kind, reviewer_class, started_at, status, head_sha, metadata_json)
        VALUES (?, 1700, 1, 'first-pass', 'codex', ?, 'running', ?, ?)`)
        .run(fixtureRepo, startedAt, HEAD, JSON.stringify({ reviewerSessionUuid: ORIGIN_SESSION, builderTag: 'grok' }));
      const readClaim = () => db.prepare('SELECT * FROM reviewed_prs WHERE pr_number = 1700').get();
      if (!missingPgid) {
        writeReviewerRunRecord(rootDir, {
          runtime: 'cli-direct', sessionUuid: ORIGIN_SESSION, state: 'spawned', pgid: 4242, spawnedAt: startedAt,
          subjectContext: { repo: fixtureRepo, prNumber: 1700, reviewerHeadSha: HEAD, reviewerSessionUuid: ORIGIN_SESSION },
        });
        let reattachments = 0;
        await recoverReviewerRunRecords({
          db, rootDir, now: recoveredAt, log, leaseRecoveryEnabled: true,
          adapter: { async reattach() { reattachments++; return { failureClass: 'daemon-bounce' }; } },
        });
        assert.equal(reattachments, 1);
        assert.ok(lines.log.some(line => line.includes('result=daemon-bounce deferred=public-hygiene-hold')));
        reapRunningPassTimeouts({ db, rootDir, log, isReviewerAlive: () => overdue, now: () => recoveredAt });
        assert.equal(readClaim().review_status, 'reviewing');
      }
      const terminal = [];
      const postedProbes = [];
      const signals = [];
      const delays = [1, 2];
      const sleeps = [];
      const reconcile = () => reconcileReviewerSessions({
        db, rootDir, now: recoveredAt, log, leaseRecoveryEnabled: true,
        probeAlive: () => overdue && (diesOn === null || !signals.some(({ signal }) => signal === diesOn)),
        verifyBouncedIdentity: async () => true,
        findReviewerProcess: () => null,
        killProcessGroup: (pgid, signal) => signals.push({ pgid, signal, priorReviewProbes: postedProbes.length }),
        sleep: async delay => { sleeps.push(delay); },
        postKillReviewReprobeDelaysMs: delays,
        fetchHeadSha: async () => {
          if (staleSnapshot) db.prepare('UPDATE reviewed_prs SET reviewer_pgid=4343 WHERE pr_number=1700').run();
          return currentHead;
        },
        findPostedReview: async (_row, { refresh }) => {
          const probe = postedProbes.push(refresh);
          if (probe === 1 || (postKillProbeFailure && probe === 3)) {
            throw Object.assign(new Error('GitHub review read refused'), { status: 403 });
          }
          return null;
        },
        onTerminalDeadSession: async ({ state, reason }) => terminal.push({ state, reason }),
        recordReviewLatencyEventImpl: () => {},
      });
      await reconcile();
      if (staleSnapshot) {
        const claim = readClaim();
        assert.equal(claim.review_status, 'reviewing');
        assert.equal(claim.reviewer_pgid, 4343);
        assert.equal(claim.reviewer_session_uuid, ORIGIN_SESSION);
        assert.deepEqual(terminal, []);
        assert.deepEqual(postedProbes, []);
        return;
      }
      if (currentHead === OTHER_HEAD) {
        assert.equal(readClaim().review_status, 'pending');
        assert.equal(readClaim().reviewer_session_uuid, null);
        assert.equal(readClaim().infra_auto_recover_attempts, 0);
        assert.deepEqual(postedProbes, [], 'a verified new head supersedes the held claim before a review probe');
        assert.deepEqual(terminal, [{ state: 'cancelled', reason: 'stale-head-superseded' }]);
        assert.deepEqual(postedProbes, []);
        assert.deepEqual([writes, captures, attestations], [[], [], []]);
        return;
      }
      assert.equal(readClaim().review_status, 'reviewing');
      assert.ok(lines.error.some(line => line.includes('reviewer_reattach_held_probe_failed') && line.includes('status=403')));
      await reconcile();
      if (postKillProbeFailure) {
        const held = readClaim();
        assert.equal(held.review_status, 'reviewing');
        assert.equal(held.reviewer_head_sha, HEAD);
        assert.equal(held.reviewer_session_uuid, ORIGIN_SESSION);
        assert.equal(held.reviewer_pgid, 4242);
        assert.deepEqual(terminal, []);
        assert.deepEqual(postedProbes, [false, false, true]);
      }
      await reconcile();
      const claim = readClaim();
      const expectedSignals = overdue ? [{ pgid: 4242, signal: 'SIGTERM', priorReviewProbes: 2 }] : [];
      if (overdue && diesOn !== 'SIGTERM') {
        expectedSignals.push({ pgid: 4242, signal: 'SIGKILL', priorReviewProbes: 2 });
      }
      assert.deepEqual(signals, expectedSignals);
      if (overdue && diesOn === null) {
        assert.equal(claim.review_status, 'failed-orphan');
        assert.match(claim.failure_message, /last_signal=SIGKILL/);
        assert.equal(claim.reviewer_head_sha, HEAD);
        assert.equal(claim.reviewer_session_uuid, ORIGIN_SESSION);
        assert.deepEqual(postedProbes, [false, false]);
        assert.deepEqual(terminal, []);
        assert.deepEqual([writes, captures, attestations], [[], [], []]);
        return;
      }
      assert.equal(claim.review_status, 'failed');
      assert.match(claim.failure_message, /^\[public-hygiene-hold\]/);
      assert.equal(claim.reviewer_head_sha, HEAD);
      assert.equal(claim.reviewer_session_uuid, ORIGIN_SESSION);
      assert.equal(claim.infra_auto_recover_attempts, 0);
      const heldGate = pickAdversarialGateStatus({ reviewRow: claim, headSha: HEAD });
      assert.equal(heldGate.state, 'pending');
      assert.equal(heldGate.reason, PUBLIC_HYGIENE_HOLD_FAILURE_CLASS);
      assert.doesNotMatch(heldGate.description, /acceptEmpty|EXAMPLE-123/);
      const movedGate = { reviewRow: claim, headSha: OTHER_HEAD };
      const headPair = { reviewedHead: HEAD, currentHead: OTHER_HEAD };
      assert.equal(pickAdversarialGateStatus(movedGate).reason, 'stale-review-head');
      assert.equal(pickAdversarialGateStatus({
        ...movedGate, reviewCarryForward: headPair,
      }).reason, 'stale-review-head');
      assert.equal(pickAdversarialGateStatus({
        ...movedGate, reviewCurrency: { ...headPair, current: true, proof: 'reviewed-rebase-replay' },
      }).reason, 'stale-review-head');
      const expectedProbes = missingPgid ? [true, true] : [false, false];
      if (overdue) expectedProbes.push(true);
      if (postKillProbeFailure) expectedProbes.push(false);
      else if (overdue) expectedProbes.push(true, true);
      assert.deepEqual(sleeps.filter(delay => delays.includes(delay)),
        overdue && !postKillProbeFailure ? delays : []);
      assert.deepEqual(postedProbes, expectedProbes);
      assert.deepEqual(terminal, [{ state: 'failed', reason: PUBLIC_HYGIENE_HOLD_FAILURE_CLASS }]);
      reapRunningPassTimeouts({ db, rootDir, log, isReviewerAlive: () => false, now: () => recoveredAt });
      const pass = db.prepare('SELECT status, metadata_json FROM reviewer_passes WHERE pr_number = 1700').get();
      assert.equal(pass.status, 'failed');
      assert.equal(JSON.parse(pass.metadata_json).failureClass, PUBLIC_HYGIENE_HOLD_FAILURE_CLASS);
      assert.deepEqual([writes, captures, attestations], [[], [], []]);
      if (redeliver) {
        const originalChunks = chunks;
        const retry = delivery(rootDir, { ...producer, sessionUuid: RETRY_SESSION, reviewDbAttemptNumber: 2 }, { log });
        const retained = retry.readReusable();
        assert.equal(retained.preservedRedelivery.originSessionUuid, ORIGIN_SESSION);
        const groundedRetry = await ground(retained.reviewText);
        const retryBody = buildReviewCommentBody({ reviewText: groundedRetry.reviewText, publicHygiene: true });
        const retryGuard = retry.armDeliveryDeadline();
        const retryPost = {
          attemptNumber: 2, reviewBody: retryBody, onBeforeReviewWrite: retryGuard.markWriteStarted,
          onPublicHygieneHold: retryGuard.holdPublicHygiene, reviewerAttribution: retained.reviewerAttribution,
        };
        await assert.rejects(postReview({ ...retryPost, currentHeadSha: OTHER_HEAD }), { failureClass: 'stale-review-head' });
        assert.equal(scans.length, 2);
        assert.deepEqual([writes, captures, attestations], [[], [], []]);
        assert.deepEqual(await postReview(retryPost), { reviewBody: record.publicHygieneHold.reviewBody });
        retryGuard.delivered();
        assert.equal(chunks, originalChunks);
        const sanitizedBody = reviewBody.replace(citation, '');
        assert.deepEqual(scans, [reviewBody, sanitizedBody, reviewBody, sanitizedBody]);
        assert.deepEqual(writes, [{ body: scans[3], event: 'REQUEST_CHANGES', commit_id: HEAD }]);
        assert.equal(captures[0].reviewBody, scans[3]);
        assert.deepEqual(captures[0].reviewerAttribution, attribution);
        assert.equal(attestations[0].reviewBody, scans[3]);
        assert.equal(attestations[0].headSha, HEAD);
        assert.deepEqual(attestations[0].reviewerAttribution, attribution);
        const [{ record: delivered }] = records(rootDir);
        assert.equal(delivered.deliveryState, 'delivered');
        assert.equal(delivered.deliveredSessionUuid, RETRY_SESSION);
        assert.equal(delivered.rawReviewText, record.rawReviewText);
        assert.deepEqual(delivered.publicHygieneHold, record.publicHygieneHold);
        return;
      }
    }
    assert.deepEqual(scans, [reviewBody, reviewBody.replace(citation, '')]);
  });
}

function writeThrottledCoreState(path) {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `${JSON.stringify({
    version: 2,
    buckets: {
      core: {
        resource: 'core',
        remaining: 59,
        resetAt: new Date(Date.now() + 57 * 60 * 1000).toISOString(),
        observedAt: new Date().toISOString(),
      },
    },
  })}\n`);
}

test('REVPOSTSTALL-01 regression: a completed review stuck in a non-settling pre-post throttle defers within the bound, preserved, with no GitHub write', { timeout: 10000 }, async (t) => {
  const rootDir = tempRoot(t);
  const timers = manualTimers();
  const { lines, log } = captureLog();
  const exits = [];
  const original = preserveOriginal(rootDir, { timers, log, exits });
  const guard = original.armDeliveryDeadline();

  // The witness shape: the shared default-credential core bucket sits below the
  // floor, so the real throttle decides to sleep until reset. The sleep never
  // settles here, standing in for the 57-minute production wait.
  const statePath = join(rootDir, 'data', 'api-cache', 'rate-limit-state.json');
  writeThrottledCoreState(statePath);
  const throttleTelemetry = [];
  let enterSleep;
  const sleepEntered = new Promise((resolve) => { enterSleep = resolve; });
  const throttle = createRateLimitThrottle({
    env: {}, logger: log, sharedStatePath: statePath,
    confirmBudgetImpl: async () => null,
    sleepImpl: () => { enterSleep(); return new Promise(() => {}); },
    recordApiCallImpl: (call) => throttleTelemetry.push(call),
  });
  let wrote = false;
  const delivery$ = guard.track('verdict-mode', throttle.awaitThrottleIfNeeded('core'))
    .then(() => { guard.markWriteStarted(); wrote = true; });
  void delivery$;
  // Wait for the real sleep seam after its asynchronous state read and status
  // write. Event-loop turns are not an I/O completion guarantee (Node 22 CI).
  await sleepEntered;
  const sleepTelemetry = throttleTelemetry.find(call => call.category === 'rate_limit_throttle_seconds');
  assert.ok(sleepTelemetry, 'the real governor entered its sleep');
  assert.equal(sleepTelemetry.extra.remaining_at_activation, 59);
  // The governor publishes its sleep as `<state>.throttled.json`, the same
  // operator-visible evidence the deployed witness left.
  assert.equal(JSON.parse(readFileSync(`${statePath}.throttled.json`, 'utf8')).remaining, 59);
  assert.equal(exits.length, 0, 'nothing exits before the bound');

  assert.equal(timers.timers.length, 1);
  assert.equal(timers.timers[0].ms, 600000);
  timers.fire();

  assert.deepEqual(exits, [1], 'the stalled delivery exits instead of waiting out the throttle');
  assert.equal(wrote, false, 'no GitHub write starts from the stalled process');
  assert.equal(guard.deferred, true);
  const stalled = lines.error.find((line) => line.startsWith('[reviewer-stalled]'));
  assert.match(stalled, /Command timed out after 600000ms \(review delivery deadline before GitHub write; phase=verdict-mode; generated review preserved for exact-head redelivery\)/);
  const receipt = JSON.parse(lines.error.find((line) => line.startsWith('[reviewer-delivery-stall] ')).slice('[reviewer-delivery-stall] '.length));
  assert.equal(receipt.phase, 'verdict-mode');
  assert.equal(receipt.headSha, HEAD);
  assert.equal(receipt.sessionUuid, ORIGIN_SESSION);
  assert.equal(receipt.preserved, true);

  // The existing runtime classifier reads this stderr as the uncharged,
  // claim-releasing reviewer-stalled class.
  const err = Object.assign(new Error('Command failed with exit code 1'), { stderr: lines.error.join('\n'), code: 1 });
  assert.equal(reviewerSignalAwareFailureClass(err, [err.message, err.stderr].join('\n'), 1), 'reviewer-stalled');

  const [{ name, record }] = records(rootDir);
  assert.ok(name.startsWith(`laceyenterprises--adversarial-review-1700-${HEAD}-first-pass-gemini-${ORIGIN_SESSION}`));
  assert.equal(record.deliveryState, 'deferred');
  assert.equal(record.rawReviewText, RAW_REVIEW);
  assert.equal(record.headSha, HEAD);
  assert.equal(record.originSessionUuid, ORIGIN_SESSION);
  assert.equal(record.botTokenEnv, 'GH_GEMINI_REVIEWER_TOKEN');
  assert.equal(record.deferrals.length, 1);
  assert.equal(record.deferrals[0].phase, 'verdict-mode');
});

test('REVPOSTSTALL-01: the next same-binding claim redelivers the preserved review once, with the original attribution and no model usage', async (t) => {
  const rootDir = tempRoot(t);
  const original = preserveOriginal(rootDir, {});
  original.armDeliveryDeadline();
  const firstTimers = manualTimers();
  void firstTimers;

  const retryTimers = manualTimers();
  const { lines, log } = captureLog();
  const exits = [];
  const retry = delivery(rootDir, { sessionUuid: RETRY_SESSION, reviewDbAttemptNumber: 2 }, { timers: retryTimers, log, exits });
  const dispatch = retry.readReusable();
  assert.ok(dispatch, 'the preserved review is reusable');
  assert.equal(dispatch.rawReviewText, RAW_REVIEW);
  assert.equal(dispatch.reviewText, RAW_REVIEW);
  assert.equal(dispatch.tokenUsage.total, 0);
  assert.equal(dispatch.tokenUsage.source, REDELIVERY_TOKEN_USAGE_SOURCE);
  assert.deepEqual(dispatch.reviewerAttribution, ATTRIBUTION, 'the retry session cannot claim the original run');
  assert.deepEqual(dispatch.execution, { model: 'gemini-3.8-flash', runtime: 'antigravity' });
  assert.equal(dispatch.preservedRedelivery.originSessionUuid, ORIGIN_SESSION);
  assert.ok(lines.log.some((line) => line.includes('"event":"reviewer-generated-review-redelivery"')));

  // The redelivery does not write a second record.
  assert.equal(retry.preserve({ rawReviewText: RAW_REVIEW, dispatch: {} }), true);
  assert.equal(records(rootDir).length, 1);

  const guard = retry.armDeliveryDeadline();
  await guard.track('verdict-mode', Promise.resolve({ verdictMode: 'enforce' }));
  guard.markWriteStarted();
  guard.markWriteStarted();
  retryTimers.fire();
  assert.deepEqual(exits, [], 'a deadline after the write started never exits');
  guard.delivered();
  assert.equal(guard.deferred, false);
  const [{ record }] = records(rootDir);
  assert.equal(record.deliveryState, 'delivered');
  assert.equal(record.deliveredSessionUuid, RETRY_SESSION);
  assert.equal(record.writeStartedSessionUuid, RETRY_SESSION);
  assert.equal(record.redeliveries.length, 1);
  assert.deepEqual(record.deliveryPhases.map((phase) => phase.phase), ['verdict-mode', 'github-write']);
  assert.ok(lines.log.some((line) => line.includes('"event":"reviewer-delivery-phases"')));

  // Delivered means delivered: a later claim does not post it again.
  assert.equal(delivery(rootDir, { sessionUuid: 'third' }).readReusable(), null);
});

test('REVPOSTSTALL-01: exact-head, identity, pass, stage, attempt and diff bindings fail closed', async (t) => {
  const rootDir = tempRoot(t);
  preserveOriginal(rootDir, {});
  const mismatches = {
    headSha: OTHER_HEAD,
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
    reviewerModel: 'codex',
    passKind: 'rereview',
    promptStage: 'last',
    reviewAttemptNumber: 2,
    verdictOnly: true,
    diff: `${DIFF}+two\n`,
    diffOnly: true,
  };
  for (const [field, value] of Object.entries(mismatches)) {
    assert.equal(delivery(rootDir, { [field]: value, sessionUuid: `retry-${field}` }).readReusable(), null, `${field} must bind`);
  }
  assert.equal(delivery(rootDir, { sessionUuid: 'retry-ok' }).readReusable()?.rawReviewText, RAW_REVIEW);
});

test('preserved reviews without workspace provenance are ineligible for redelivery', (t) => {
  const rootDir = tempRoot(t);
  preserveOriginal(rootDir, {});
  const [{ name, record }] = records(rootDir);
  delete record.diffOnly;
  writeFileSync(join(rootDir, 'data', 'reviewer-generated-reviews', name), JSON.stringify(record));
  assert.equal(delivery(rootDir, { sessionUuid: 'retry-legacy' }).readReusable(), null);
});

test('REVPOSTSTALL-01: a record whose GitHub write started is never redelivered blindly', async (t) => {
  const rootDir = tempRoot(t);
  const timers = manualTimers();
  const exits = [];
  const original = preserveOriginal(rootDir, { timers, exits });
  const guard = original.armDeliveryDeadline();
  guard.markWriteStarted();
  timers.fire();
  assert.deepEqual(exits, []);
  assert.equal(records(rootDir)[0].record.deliveryState, 'write-started');
  const { lines, log } = captureLog();
  assert.equal(delivery(rootDir, { sessionUuid: RETRY_SESSION }, { log }).readReusable(), null);
  assert.ok(lines.warn.some((line) => /reached a GitHub write/.test(line)));
});

test('REVPOSTSTALL-01: tampered bodies and invalid attribution are not reused', async (t) => {
  const rootDir = tempRoot(t);
  preserveOriginal(rootDir, {});
  const dir = join(rootDir, 'data', 'reviewer-generated-reviews');
  const [{ name, record }] = records(rootDir);
  writeFileSync(join(dir, name), JSON.stringify({ ...record, rawReviewText: `${RAW_REVIEW}injected` }));
  assert.equal(delivery(rootDir, { sessionUuid: 'tampered' }).readReusable(), null);
  writeFileSync(join(dir, name), JSON.stringify({ ...record, reviewerAttribution: { ...ATTRIBUTION, extra: 'x' } }));
  assert.equal(delivery(rootDir, { sessionUuid: 'bad-attribution' }).readReusable(), null);
});

for (const [label, mutate] of [
  ['changed processed text', (record) => ({ ...record, reviewText: `${record.reviewText}injected` })],
  ['missing processed digest', (record) => { const next = { ...record }; delete next.reviewTextSha256; return next; }],
  ['wrong processed digest', (record) => ({ ...record, reviewTextSha256: '0'.repeat(64) })],
  ['null processed text replacing a string', (record) => ({ ...record, reviewText: null })],
  ['non-string processed text', (record) => ({ ...record, reviewText: [] })],
]) {
  test(`REVPOSTSTALL-01: ${label} never reuses cached publication text`, (t) => {
    const rootDir = tempRoot(t);
    preserveOriginal(rootDir, {});
    const [{ name, record }] = records(rootDir);
    const changed = mutate(record);
    assert.equal(changed.rawReviewText, RAW_REVIEW, 'the original model body stays intact');
    assert.equal(changed.rawReviewSha256, record.rawReviewSha256);
    writeFileSync(join(rootDir, 'data', 'reviewer-generated-reviews', name), JSON.stringify(changed));
    assert.equal(delivery(rootDir, { sessionUuid: RETRY_SESSION }).readReusable(), null);
  });
}

test('REVPOSTSTALL-01: intact processed text may differ from the intact raw model reply', (t) => {
  const rootDir = tempRoot(t);
  const original = delivery(rootDir);
  const processed = RAW_REVIEW.trim();
  assert.equal(original.preserve({ rawReviewText: RAW_REVIEW, dispatch: { reviewText: processed, needsSanitize: false } }), true);
  const reused = delivery(rootDir, { sessionUuid: RETRY_SESSION }).readReusable();
  assert.equal(reused.reviewText, processed);
  assert.equal(reused.rawReviewText, RAW_REVIEW);
});

test('REVPOSTSTALL-01: a raw-only record still returns through the sanitizer', (t) => {
  const rootDir = tempRoot(t);
  assert.equal(delivery(rootDir).preserve({ rawReviewText: RAW_REVIEW, dispatch: { needsSanitize: true } }), true);
  const reused = delivery(rootDir, { sessionUuid: RETRY_SESSION }).readReusable();
  assert.equal(reused.reviewText, undefined);
  assert.equal(reused.rawReviewText, RAW_REVIEW);
  assert.equal(reused.needsSanitize, true);
});

test('REVPOSTSTALL-01: the fallback producer is bound, not the pre-dispatch route', async (t) => {
  const rootDir = tempRoot(t);
  const routed = delivery(rootDir, { reviewerModel: 'codex', botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN' });
  assert.equal(routed.preserve({ rawReviewText: RAW_REVIEW, dispatch: { reviewText: RAW_REVIEW },
    reviewerModel: 'gemini', botTokenEnv: 'GH_GEMINI_REVIEWER_TOKEN' }), true);
  const [{ record }] = records(rootDir);
  assert.equal(record.reviewerModel, 'gemini');
  assert.equal(record.botTokenEnv, 'GH_GEMINI_REVIEWER_TOKEN');
  assert.equal(delivery(rootDir, { reviewerModel: 'codex', botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN', sessionUuid: 'x' }).readReusable(), null);
});

test('REVPOSTSTALL-01: without a head nothing is preserved, but delivery stays bounded', async (t) => {
  const rootDir = tempRoot(t);
  const timers = manualTimers();
  const { lines, log } = captureLog();
  const exits = [];
  const headless = delivery(rootDir, { headSha: null }, { timers, log, exits });
  assert.equal(headless.readReusable(), null);
  assert.equal(headless.preserve({ rawReviewText: RAW_REVIEW }), false);
  headless.armDeliveryDeadline().track('token-refresh', new Promise(() => {}));
  timers.fire();
  assert.deepEqual(exits, [1]);
  assert.ok(lines.error.some((line) => /phase=token-refresh; generated review not preserved/.test(line)));
});

test('REVPOSTSTALL-01: a store write failure never fails a completed review', () => {
  const { lines, log } = captureLog();
  const failing = createGeneratedReviewDelivery({
    rootDir: '/nonexistent', repo: 'o/r', prNumber: 1, headSha: HEAD, passKind: 'first-pass',
    reviewerModel: 'gemini', botTokenEnv: 'GH_GEMINI_REVIEWER_TOKEN', reviewAttemptNumber: 1,
    promptStage: 'first', diff: DIFF, sessionUuid: 's', log,
    writeFileAtomicImpl: () => { throw new Error('disk full'); },
  });
  assert.equal(failing.preserve({ rawReviewText: RAW_REVIEW }), false);
  assert.ok(lines.warn.some((line) => /failed to preserve generated review/.test(line)));
});

test('REVPOSTSTALL-01: the delivery deadline is load-aware, capped and inside the process deadline', () => {
  const calls = [];
  const loadAware = (ms, opts) => { calls.push([ms, opts]); return ms * 3; };
  assert.equal(resolveDeliveryDeadlineMs({ env: {}, loadAwareTimeoutMsImpl: loadAware }), DELIVERY_DEADLINE_NOMINAL_MS * 3);
  assert.deepEqual(calls[0], [DELIVERY_DEADLINE_NOMINAL_MS, { maxMs: DELIVERY_DEADLINE_MAX_MS }]);
  assert.equal(resolveDeliveryDeadlineMs({ env: { ADVERSARIAL_REVIEW_DELIVERY_DEADLINE_MS: '45000' } }), 45000);
  assert.equal(resolveDeliveryDeadlineMs({ env: { ADVERSARIAL_REVIEW_DELIVERY_DEADLINE_MS: '0' }, loadAwareTimeoutMsImpl: () => 7000 }), 7000);
  const now = () => 1_000_000;
  assert.equal(resolveDeliveryDeadlineMs({ env: { ADVERSARIAL_REVIEW_DELIVERY_DEADLINE_MS: '600000' },
    processDeadlineAt: 1_000_000 + PROCESS_DEADLINE_MARGIN_MS + 90_000, now }), 90_000);
  assert.equal(resolveDeliveryDeadlineMs({ env: { ADVERSARIAL_REVIEW_DELIVERY_DEADLINE_MS: '600000' },
    processDeadlineAt: 1_000_000, now }), 1000, 'an exhausted process budget defers at once, never a fresh timer');
});

test('REVPOSTSTALL-01: the Gemini process deadline exposes its deadline for the delivery bound', () => {
  const unarmed = createGeminiReviewerProcessDeadline({ initialMs: 60_000 });
  assert.equal(unarmed.deadlineAt, null);
  const armed = createGeminiReviewerProcessDeadline({ initialMs: 60_000, now: () => 5_000,
    setTimeoutImpl: () => ({ unref() {} }), clearTimeoutImpl: () => {} });
  armed.arm();
  assert.equal(armed.deadlineAt, 65_000);
  armed.dispose();
});

test('REVPOSTSTALL-01: postGitHubReview signals the write boundary after its throttle and before the GitHub write', async (t) => {
  const rootDir = tempRoot(t);
  const previous = process.env.GHO_RATE_LIMIT_SHARED_STATE_PATH;
  process.env.GHO_RATE_LIMIT_SHARED_STATE_PATH = join(rootDir, 'empty-rate-limit-state.json');
  t.after(() => {
    if (previous === undefined) delete process.env.GHO_RATE_LIMIT_SHARED_STATE_PATH;
    else process.env.GHO_RATE_LIMIT_SHARED_STATE_PATH = previous;
  });
  const order = [];
  await reviewerTest.postGitHubReview('laceyenterprises/demo', 42, 'review body', 'GH_CODEX_REVIEWER_TOKEN',
    async (command) => {
      order.push(`exec:${command}`);
      return { stdout: JSON.stringify({ id: 4242, commit_id: HEAD }) };
    },
    {
      rootDir,
      env: { GH_CODEX_REVIEWER_TOKEN: 'ghp_fixture', PATH: '/usr/bin', HOME: rootDir },
      reviewerIdentity: 'codex-reviewer-lacey',
      reviewerHeadSha: HEAD,
      prepareReviewWrite: async () => { order.push('prepare'); },
      onBeforeReviewWrite: () => order.push('write-boundary'),
    });
  assert.deepEqual(order, ['prepare', 'write-boundary', 'exec:gh']);
});

test('custody holds preserve the generated review and release its claim without charging an attempt', async t => {
  const rootDir = tempRoot(t);
  const config = join(rootDir, 'config.yaml');
  const bin = join(rootDir, 'modules/worker-pool/bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(config, 'version: 1\nfactory_custody:\n  excluded_repositories: [laceyenterprises/demo]\n');
  writeFileSync(join(bin, 'hq'), '#!/bin/sh\nexit 75\n', { mode: 0o700 });
  const overrides = { AGENT_OS_CONFIG_PATH: config, AGENT_OS_DEPLOY_CHECKOUT: rootDir };
  for (const [key, value] of Object.entries(overrides)) {
    const prior = process.env[key];
    process.env[key] = value;
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
  }
  const generated = delivery(rootDir);
  assert.equal(generated.preserve({ rawReviewText: RAW_REVIEW }), true);
  const guard = generated.armDeliveryDeadline();
  const blocked = await reviewerTest.postGitHubReview('laceyenterprises/demo', 42, RAW_REVIEW, 'GH_CODEX_REVIEWER_TOKEN',
    async () => assert.fail('a custody hold must precede the write'), {
      rootDir, env: { GH_CODEX_REVIEWER_TOKEN: 'ghp_fixture', PATH: '/usr/bin', HOME: rootDir },
      reviewerIdentity: 'codex-reviewer-lacey', reviewerHeadSha: HEAD,
      prepareReviewWrite: async () => {}, onBeforeReviewWrite: guard.markWriteStarted,
    }).catch(error => error);
  assert.equal(blocked.code, 'FACTORY_CUSTODY_HELD');
  assert.equal(guard.writeStarted, false);
  assert.equal(delivery(rootDir, { sessionUuid: RETRY_SESSION }).readReusable().rawReviewText, RAW_REVIEW);
  guard.delivered();
  const failureClass = reviewerSignalAwareFailureClass(blocked, '', reviewerPostFailureExitCode(blocked));
  assert.equal(failureClass, FACTORY_CUSTODY_HOLD_FAILURE_CLASS);
  const db = new Database(':memory:');
  t.after(() => db.close());
  ensureReviewStateSchema(db);
  db.prepare(`INSERT INTO reviewed_prs (repo, pr_number, reviewed_at, reviewer, review_status, reviewer_session_uuid, review_attempts)
    VALUES ('laceyenterprises/demo', 42, '2026-01-01', 'codex', 'reviewing', ?, 2)`).run(ORIGIN_SESSION);
  const settled = settleReviewerAttempt({
    repoPath: 'laceyenterprises/demo', prNumber: 42, reviewerSessionUuid: ORIGIN_SESSION,
    result: { ok: false, failureClass }, statements: { releaseReviewerClaim: prepareReleaseReviewerClaim(db) },
  });
  assert.equal(settled.reason, FACTORY_CUSTODY_HOLD_FAILURE_CLASS);
  assert.deepEqual(db.prepare('SELECT review_status, review_attempts FROM reviewed_prs').get(),
    { review_status: 'pending', review_attempts: 2 });
});

test('a custody hold on retry after review transport starts stays ambiguous', async t => {
  const rootDir = tempRoot(t);
  const generated = delivery(rootDir);
  generated.preserve({ rawReviewText: RAW_REVIEW });
  const guard = generated.armDeliveryDeadline();
  let posts = 0;
  let readbacks = 0;
  let preparations = 0;
  await assert.rejects(reviewerTest.postGitHubReview('laceyenterprises/demo', 42, RAW_REVIEW, 'GH_CODEX_REVIEWER_TOKEN',
    async (_command, args) => {
      if (args.includes('POST')) {
        posts += 1;
        throw Object.assign(new Error('503 Service Unavailable'), { status: 503 });
      }
      assert.ok(args.includes('--paginate'));
      readbacks += 1;
      return { stdout: '[]' };
    }, {
      rootDir, env: { GH_CODEX_REVIEWER_TOKEN: 'ghp_fixture', PATH: '/usr/bin', HOME: rootDir },
      reviewerIdentity: 'codex-reviewer-lacey', reviewerHeadSha: HEAD,
      prepareReviewWrite: async () => {
        if (++preparations === 2) throw Object.assign(new Error('custody held'), { code: 'FACTORY_CUSTODY_HELD' });
      },
      onBeforeReviewWrite: guard.markWriteStarted,
    }), error => {
    assert.equal(error.name, 'AmbiguousReviewerPostUnreconciledError');
    assert.equal(error.cause.code, 'FACTORY_CUSTODY_HELD');
    assert.equal(reviewerPostFailureExitCode(error), 1);
    return true;
  });
  assert.equal(posts, 1);
  assert.equal(readbacks, 1);
  assert.equal(guard.writeStarted, true);
  assert.equal(delivery(rootDir, { sessionUuid: RETRY_SESSION }).readReusable(), null);
});

test('REVPOSTSTALL-01: reviewer.mjs preserves before side calls, tracks them under the bound, and marks delivery', () => {
  const source = readFileSync(new URL('../src/reviewer.mjs', import.meta.url), 'utf8');
  const at = (needle, from = 0) => {
    const index = source.indexOf(needle, from);
    assert.notEqual(index, -1, `missing ${needle}`);
    return index;
  };
  const main = at('async function main()');
  const readReusable = at('generatedReview.readReusable()', main);
  assert.ok(readReusable < at('dispatch = preservedDispatch || await reviewWithSizeRecovery()', main));
  const preserved = at('generatedReview.preserve({', main);
  assert.ok(at('DEBUG: review completed', main) < preserved);
  const generated = at('Review generated (', main);
  assert.ok(preserved < generated);
  const armed = at('generatedReview.armDeliveryDeadline({ processDeadlineAt: geminiDeadline.deadlineAt })', main);
  assert.ok(generated < armed);
  const refresh = at("deliveryGuard.track('token-refresh', refreshReviewerTokensForSideCalls(", main);
  const verdict = at("deliveryGuard.track('verdict-mode', fetchCurrentHeadVerdictMode(", main);
  assert.ok(armed < refresh && refresh < verdict && verdict < at('Verdict mode for', main));
  const post = at('await postGitHubReviewWithCapture({', main);
  assert.ok(at('onBeforeReviewWrite: deliveryGuard.markWriteStarted', post) < at('Review posted to', post));
  assert.ok(at('deliveryGuard.delivered()', post) < at('reportReviewerPostFailure(err', post));
  const postFn = at('async function postGitHubReview(');
  const throttle = at("await awaitThrottleIfNeeded('core', githubCredential({ token }))", postFn);
  assert.ok(throttle < at('reviewerHeadSha, env: adapterEnv, beforeFactoryMutation', postFn));
});


test('REVPOSTSTALL-01: a failed durable write checkpoint refuses publication and preserves exact-head retry', (t) => {
  const rootDir = tempRoot(t);
  const timers = manualTimers();
  let diskFails = false;
  const original = delivery(rootDir, {
    writeFileAtomicImpl(...args) {
      if (diskFails) throw new Error('fixture store unavailable');
      return writeFileAtomic(...args);
    },
  }, { timers });
  assert.equal(original.preserve({ rawReviewText: RAW_REVIEW, dispatch: { reviewText: RAW_REVIEW } }), true);
  const guard = original.armDeliveryDeadline();
  diskFails = true;
  let publicWrites = 0;
  let failure;
  assert.throws(() => {
    try { guard.markWriteStarted(); } catch (error) { failure = error; throw error; }
    publicWrites += 1;
  }, { code: 'generated-review-write-checkpoint-failed' });
  assert.equal(publicWrites, 0);
  assert.equal(guard.writeStarted, false);
  assert.equal(timers.timers[0].cleared, false, 'deadline still owns a pre-write failure');
  assert.equal(reviewerSignalAwareFailureClass(failure, failure.message, 1), 'reviewer-stalled', 'the saved review is retried without charging a model rerun');
  assert.equal(delivery(rootDir, { sessionUuid: RETRY_SESSION }).readReusable()?.rawReviewText, RAW_REVIEW);
});

test('REVPOSTSTALL-01: a failed delivered update cannot undo the durable write boundary', (t) => {
  const rootDir = tempRoot(t);
  let diskFails = false;
  const original = delivery(rootDir, {
    writeFileAtomicImpl(...args) {
      if (diskFails) throw new Error('fixture delivered update unavailable');
      return writeFileAtomic(...args);
    },
  });
  assert.equal(original.preserve({ rawReviewText: RAW_REVIEW, dispatch: { reviewText: RAW_REVIEW } }), true);
  const guard = original.armDeliveryDeadline();
  guard.markWriteStarted();
  diskFails = true;
  guard.delivered();
  assert.equal(records(rootDir)[0].record.deliveryState, 'write-started');
  assert.equal(delivery(rootDir, { sessionUuid: RETRY_SESSION }).readReusable(), null);
});

test('REVPOSTSTALL-01: an initially unavailable store without a reusable record keeps ordinary delivery', () => {
  const original = createGeneratedReviewDelivery({
    rootDir: '/nonexistent', repo: 'fixture/repo', prNumber: 1, headSha: HEAD,
    passKind: 'first-pass', reviewerModel: 'gemini', botTokenEnv: 'FIXTURE_TOKEN',
    reviewAttemptNumber: 1, promptStage: 'first', diff: DIFF,
    writeFileAtomicImpl() { throw new Error('fixture initial store unavailable'); },
    log: { warn() {}, log() {}, error() {} },
  });
  assert.equal(original.preserve({ rawReviewText: RAW_REVIEW }), false);
  const guard = original.armDeliveryDeadline();
  assert.doesNotThrow(() => guard.markWriteStarted());
  assert.equal(guard.writeStarted, true);
});
