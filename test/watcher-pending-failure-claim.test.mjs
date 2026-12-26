import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { ensureReviewStateSchema } from '../src/review-state.mjs';
import { HAMMER_REVIEW_CYCLE_PARKED, readHammerReviewPark, parkOverBudgetHammerReview } from '../src/hammer-review-cycle-cap.mjs';
import {
  prepareMarkUnknownFailureRetryAttemptStarted,
  prepareMarkReviewPopulationRetryAttemptStarted,
  prepareMarkInfraAutoRecoveryAttemptStarted,
  prepareMarkDaemonBounceRecoveryAttemptStarted,
  prepareMarkTokenRefreshRecoveryAttemptStarted,
  prepareMarkAttemptStarted,
  prepareFinalizePendingTerminalFailure,
  prepareReviewRowInTerminalFailureState,
} from '../src/review-state-statements.mjs';
import {
  INFRA_RECOVERABLE_FAILURE_CLASSES,
  infraRecoverableFailureClass,
  unknownReviewerCommandFailureClass,
} from '../src/reviewer-failure-classification.mjs';
import { reviewPopulationRetryDecision } from '../src/reviewer-route-selection.mjs';
import { DAEMON_BOUNCE_FAILURE_CLASS, isDaemonBounceFailure } from '../src/daemon-bounce-recovery.mjs';
import { claimWithExhaustedHeadMergeCustody, exhaustedHeadVerdictReason,
  isAutomaticClosureReviewRequested, isRepairEpochReviewRequested } from '../src/exhausted-head-verdict.mjs';
import { isCompletedFinalRemediationJob } from '../src/comment-only-final-round.mjs';

const REPO = 'example-org/example-repo';
const PR = 421;
const HEAD = 'a'.repeat(40);
const REPAIR_REASON = `system-repair-epoch:repair-22a92295-e0ce-44c9-a369-ba6b1829384c:${HEAD}`;
const FAILED_AT = '2026-10-20T12:00:00.000Z';
const ATTEMPT_AT = '2026-10-20T12:10:00.000Z';

for (const [branch, message] of [
  ['UnknownFailure', '[unknown] Command failed with code 1'],
  ['ReviewPopulation', 'Reviewer session fixture-session is no longer alive and no GitHub review was found'],
]) {
  test(`PENDINGCLAIM-01 reproduction: lease-released ${branch} failure is claimed`, () => {
    const db = new Database(':memory:');
    try {
      ensureReviewStateSchema(db);
      db.prepare(`INSERT INTO reviewed_prs
        (repo, pr_number, reviewed_at, reviewer, pr_state, review_status,
         failed_at, failure_message, review_attempts, reviewer_head_sha,
         reviewer_session_uuid, reviewer_pgid)
        VALUES (?, ?, ?, 'codex', 'open', 'pending', ?, ?, 1, ?, 'fixture-session', 12345)`)
        .run(REPO, PR, FAILED_AT, FAILED_AT, message, HEAD);
      const prefix = [ATTEMPT_AT, 'replacement-session', HEAD, HEAD, 60000, '2026-10-20T12:11:00.000Z'];
      const args = branch === 'UnknownFailure'
        ? [...prefix, REPO, PR, HEAD, 3]
        : [...prefix, HEAD, ATTEMPT_AT, HEAD, REPO, PR, HEAD, HEAD, 1];
      const prepare = branch === 'UnknownFailure'
        ? prepareMarkUnknownFailureRetryAttemptStarted : prepareMarkReviewPopulationRetryAttemptStarted;
      const result = prepare(db).run(...args);
      assert.equal(result.changes, 1);
      assert.equal(db.prepare('SELECT review_status FROM reviewed_prs').get().review_status, 'reviewing');
    } finally { db.close(); }
  });
}

// Execute the production classifier and single-claim closure with an in-memory
// handle. Importing pollonce-phases directly opens the process-wide state DB;
// slicing these exact blocks keeps this invariant independent of any host state,
// service, CLI, or network. Missing/moved anchors fail rather than skip coverage.
const source = readFileSync(new URL('../src/pollonce-phases.mjs', import.meta.url), 'utf8');
function between(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `production block ${start} exists`);
  return source.slice(from, to);
}
function execute(code, bindings) {
  return new Function(...Object.keys(bindings), code)(...Object.values(bindings));
}

const terminalPredicate = between('export function reviewRowInTerminalFailureState(',
  'export function finalizePendingTerminalFailureState(').replace('export ', '');
const classify = between('      const inTerminalFailure = reviewRowInTerminalFailureState(current,',
  '      if (populationRetry.matched && populationRetry.action');
const retryablePopulation = between('      const reviewPopulationRetryable = Boolean(',
  '      if (inTerminalFailure && !infraRecoveryClass');
const claimClosure = between('            const claimBranch = tokenRefreshRecovery',
  '            const claimWithSnapshot = (holdReleaseId');
const snapshotAndRefund = between('            let preClaimRow = null;',
  '            // TOKDZ-01:');
const custodyClaim = between('            const claimWithSnapshot = (holdReleaseId',
  '            if (result.reason) {');
const custodyBase = between('      const mergeCustodyBase = () => {',
  '      const mergeCustodyDeferral =');
const claimAndFailureLog = between('            const claimWithSnapshot = (holdReleaseId',
  "            if (route.reviewerModel === 'codex')");
const snapshotDiagnostic = between('              // PENDINGCLAIM-03:',
  '              console.log(unchangedShape && stillClaimable');
const parkUnknown = between('        if (unknownFailureClass) {\n          finalizePendingTerminalFailureState(current);',
  "        if (populationRetry.matched && populationRetry.action === 'exhausted')");

const closerPreflight = between('            const deliveredHead = readDeliveredHead();',
  '            reservation = await reserveReviewerMemoryAdmission');

for (const mode of ['suppressed', 'no delivered review', 'operator intent arrives', 'request changes']) {
  test(`preflight reads the delivered head once with ${mode}`, async () => {
    const previousHead = 'b'.repeat(40);
    const row = {
      revision_ref: HEAD, rereview_requested_at: FAILED_AT,
      rereview_reason: `auto-refresh: posted review on stale head ${previousHead}`,
    };
    let deliveredReads = 0;
    let ownerReads = 0;
    const lanes = [];
    const closerCommitCache = new Map();
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const bindings = {
      tenureReviewRequired: false, forcedReviewIntent: null,
      current: row, subject: { headSha: HEAD }, repoPath: REPO, prNumber: PR,
      readDeliveredHead: () => {
        deliveredReads += 1;
        return mode === 'no delivered review' ? null : previousHead;
      },
      isAutomaticClosureReviewRequested,
      closerCommitCache,
      getHeadCloserCommitSuppressionWithBoundedRetry: async ({ commitCache }) => {
        assert.equal(commitCache, closerCommitCache);
        ownerReads += 1;
        return { suppressed: true, reason: 'active-closer-published-head' };
      },
      explicitIntentForHead: () => mode === 'operator intent arrives',
      stmtGetReviewRow: { get: () => mode === 'request changes'
        ? { ...row, rereview_reason: 'human review' } : row },
      observeReviewLane: lane => lanes.push(lane),
    };
    const result = await new AsyncFunction(...Object.keys(bindings), closerPreflight)(...Object.values(bindings));
    assert.equal(deliveredReads, 1, 'both preflight predicates reuse the same delivered head');
    assert.equal(ownerReads, mode === 'no delivered review' ? 0 : 1);
    assert.deepEqual(result, mode === 'suppressed'
      ? { dispatched: false, reason: 'active-closer-published-head' } : undefined);
    assert.equal(lanes.length, mode === 'suppressed' ? 1 : 0);
  });
}

const factories = {
  stmtMarkUnknownFailureRetryAttemptStarted: prepareMarkUnknownFailureRetryAttemptStarted,
  stmtMarkReviewPopulationRetryAttemptStarted: prepareMarkReviewPopulationRetryAttemptStarted,
  stmtMarkInfraAutoRecoveryAttemptStarted: prepareMarkInfraAutoRecoveryAttemptStarted,
  stmtMarkDaemonBounceRecoveryAttemptStarted: prepareMarkDaemonBounceRecoveryAttemptStarted,
  // These two are deliberate controls: their SQL must remain unchanged.
  stmtMarkTokenRefreshRecoveryAttemptStarted: prepareMarkTokenRefreshRecoveryAttemptStarted,
  stmtMarkAttemptStarted: prepareMarkAttemptStarted,
};
const cases = [
  ['unknown', 'Command failed with code 1', 'stmtMarkUnknownFailureRetryAttemptStarted'],
  ['population', 'generated-but-not-posted: no GitHub review found', 'stmtMarkReviewPopulationRetryAttemptStarted'],
  ['infra', '[hcp-unavailable] synthetic failure', 'stmtMarkInfraAutoRecoveryAttemptStarted'],
  ['tagged command failure', '[unknown] Command failed with code 1', 'stmtMarkInfraAutoRecoveryAttemptStarted'],
  ['daemon bounce', '[daemon-bounce] synthetic interruption', 'stmtMarkDaemonBounceRecoveryAttemptStarted'],
  ['token refresh control', '[token-refresh-pending] synthetic hold', 'stmtMarkTokenRefreshRecoveryAttemptStarted'],
];

function fixture(overrides = {}, { nullableStates = false } = {}) {
  const db = new Database(':memory:');
  ensureReviewStateSchema(db);
  if (nullableStates) {
    // Exercise legacy NULL states against the real CASes, including COALESCE.
    // Only this empty in-memory table relaxes today's NOT NULL declarations.
    const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'reviewed_prs'").get();
    db.exec('DROP TABLE reviewed_prs');
    db.exec(sql.replace(/\b(pr_state|review_status)(\s+TEXT) NOT NULL/g, '$1$2'));
  }
  const row = {
    repo: REPO, pr_number: PR, reviewed_at: FAILED_AT, reviewer: 'codex', pr_state: 'open',
    review_status: 'pending', review_attempts: 1, failed_at: FAILED_AT,
    failure_message: 'Command failed with code 1', reviewer_head_sha: HEAD,
    reviewer_started_at: FAILED_AT, reviewer_session_uuid: 'fixture-session', reviewer_pgid: 12345,
    ...overrides,
  };
  db.prepare(`INSERT INTO reviewed_prs (${Object.keys(row).join(', ')})
    VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row));
  const read = () => db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?').get(REPO, PR);
  const stmtReviewRowInTerminalFailureState = prepareReviewRowInTerminalFailureState(db);
  const predicate = execute(`${terminalPredicate}; return reviewRowInTerminalFailureState;`,
    { stmtReviewRowInTerminalFailureState, isDaemonBounceFailure });
  return { db, read, predicate };
}

function route(f, head = HEAD) {
  return execute(`${classify}\n${retryablePopulation}
    return { inTerminalFailure, infraRecoveryClass, unknownFailureClass, populationRetry,
      unknownFailureAttempts, unknownFailureRetryable, reviewPopulationRetryable, reviewPopulationRetryConfig };`, {
    current: f.read(), subject: { headSha: head }, reviewRowInTerminalFailureState: f.predicate,
    infraRecoverableFailureClass, unknownReviewerCommandFailureClass,
    normalizeReviewPopulationRetryConfig: config => config,
    resolveReviewPopulationRetryConfig: () => ({ maxAttempts: 1, backoffSeconds: 0 }),
    reviewPopulationRetryDecision, REVIEW_UNKNOWN_FAILURE_MAX_RETRIES: 3,
  });
}

function claimBindings(f, decision, head = HEAD) {
  const selected = [];
  const statements = Object.fromEntries(Object.entries(factories).map(([name, prepare]) => {
    const stmt = prepare(f.db);
    return [name, { run(...args) { selected.push(name); return stmt.run(...args); } }];
  }));
  return {
    selected,
    bindings: {
      // Before any CAS runs, the post-CAS re-read the diagnostic judges is the
      // captured row itself; claimAndFailureLog shadows this with a real re-read.
      ...decision, ...statements, current: f.read(), afterClaim: f.read(), tokenRefreshRecovery: decision.infraRecoveryClass === 'token-refresh-pending',
      claimRow: f.read(), checkExhaustedHold: false, isRepairEpochReviewRequested, isCompletedFinalRemediationJob,
      repairFinalFixAllPending: () => false, readFinalRemediationPush: () => null, readDeliveredHead: () => null,
      effectiveDomainId: 'fixture', CODE_PR_DOMAIN_ID: 'code-pr',
      DAEMON_BOUNCE_FAILURE_CLASS, attemptAt: ATTEMPT_AT, reviewerSessionUuid: 'replacement-session',
      reviewerHeadSha: head, pendingRevisionRef: head, reviewerTimeoutMs: 60000,
      reviewerLeaseExpiresAt: '2026-10-20T12:11:00.000Z', repoPath: REPO, prNumber: PR,
      INFRA_AUTO_RECOVER_CAP: 3, REVIEW_UNKNOWN_FAILURE_MAX_RETRIES: 3, cascadeRetryDue: false,
      reviewRowInTerminalFailureState: f.predicate,
      db: f.db, readReviewPark: () => readHammerReviewPark({ db: f.db, repo: REPO, prNumber: PR }),
    },
  };
}

test('the pending failure claim leaves a parked PR untouched', () => {
  const f = fixture();
  try {
    const before = f.read();
    const { bindings, selected } = claimBindings(f, route(f));
    assert.equal(f.db.transaction(() => parkOverBudgetHammerReview(f.db, {
      repo: REPO, prNumber: PR, headSha: HEAD, requestedAt: ATTEMPT_AT, cap: 0,
      context: { headSha: HEAD, unavailable: true },
    })).immediate(), true);
    assert.deepEqual(execute(`${claimClosure}\nreturn claimReviewer();`, bindings), { changes: 0, parked: true });
    assert.deepEqual(selected, []);
    assert.deepEqual(f.read(), before);
  } finally {
    f.db.close();
  }
});

test('the watcher processes retrigger before paging or running reviewer recovery for a parked PR', async () => {
  const parkGate = between('      const readReviewPark = () => readHammerReviewPark(',
    '      if (!subject.terminal && isDaemonBounceFailure(existing))');
  const label = 'retrigger-review';
  for (const [labels, release, expectedCalls] of [
    [[], false, ['page']],
    [[label], false, ['retrigger', 'page']],
    [[label], true, ['retrigger']],
  ]) {
    let park = { head_sha: HEAD, reason: 'cap reached' };
    const calls = [];
    const outcome = await execute(`return (async () => { ${parkGate}\nreturn 'reviewer-recovery'; })();`, {
      subject: { terminal: false }, db: null, ROOT: null, repoPath: REPO, prNumber: PR,
      readHammerReviewPark: () => park,
      observeClosureWait: async () => { calls.push('page'); },
      consumeReviewRetrigger: async () => {
        calls.push('retrigger');
        if (release) park = undefined;
      },
      prLabelNames: labels, RETRIGGER_REVIEW_LABEL: label, HAMMER_REVIEW_CYCLE_PARKED,
    });
    assert.deepEqual(calls, expectedCalls);
    assert.deepEqual(outcome, release ? undefined : [HAMMER_REVIEW_CYCLE_PARKED, 'operator']);
  }
});

for (const mode of ['hold-release', 'pool', 'exhausted-head-hold']) {
  for (const defaultBaseBranch of [undefined, 'release']) {
    test(`${mode} custody claim refunds its transactional snapshot (base=${defaultBaseBranch || 'main'})`, () => {
      const rootDir = mkdtempSync(join(tmpdir(), 'custody-refund-'));
      const f = fixture({ failed_at: null, failure_message: null, revision_ref: HEAD,
        rereview_requested_at: FAILED_AT, rereview_reason: mode === 'pool' ? REPAIR_REASON : exhaustedHeadVerdictReason(HEAD) });
      try {
        const { bindings, selected } = claimBindings(f, route(f));
        // The queue's admission snapshot is stale by the time its claim runs.
        f.db.prepare('UPDATE reviewed_prs SET review_attempts = 4, linear_ticket = ?').run('FIXTURE-1');
        const expected = f.read();
        let fenced = false;
        const result = execute(`${custodyBase}\n${snapshotAndRefund}\n${claimClosure}\n${custodyClaim}
          return { result, preClaimRow, releaseUnexecutedReviewClaim };`, {
          ...bindings, claimRow: expected, db: f.db, ROOT: rootDir, effectiveDomainId: 'code-pr', tenureReviewRequired: false,
          subject: { headSha: HEAD },
          loadConfigCached: () => ({ getMergeAuthorityConfig: () => ({ defaultBaseBranch }) }),
          loadDomainConfig: () => ({}),
          resolveMergeAuthorityConfigFromDomain: (_domain, config) => config,
          holdReleaseId: mode === 'hold-release' ? 'release-fixture' : null,
          reviewerPoolConfig: { enabled: mode === 'pool' },
          checkExhaustedHold: mode === 'exhausted-head-hold',
          explicitIntentForHead: () => false,
          stmtGetReviewRow: { get() {
            assert.equal(f.db.inTransaction, true, 'snapshot is read inside the claim transaction');
            return f.read();
          } },
          claimWithExhaustedHeadMergeCustody(options, claim) {
            fenced = true;
            assert.equal(options.base, defaultBaseBranch || 'main');
            return claimWithExhaustedHeadMergeCustody(options, claim);
          },
        });
        assert.equal(fenced, true);
        assert.deepEqual(selected, ['stmtMarkAttemptStarted']);
        assert.equal(result.result.claim.changes, 1);
        assert.deepEqual(result.preClaimRow, expected);
        assert.notDeepEqual(result.preClaimRow, bindings.current);
        assert.equal(f.read().review_status, 'reviewing');
        f.db.prepare("UPDATE reviewed_prs SET reviewer = 'claude', codex_broker_provider = 'fixture'").run();
        assert.equal(result.releaseUnexecutedReviewClaim().changes, 1);
        assert.deepEqual(f.read(), expected, 'refund restores every claim and routing field');
        assert.equal(result.releaseUnexecutedReviewClaim().changes, 0, 'refund is session guarded');
      } finally {
        f.db.close();
        rmSync(rootDir, { recursive: true, force: true });
      }
    });
  }
}

for (const reason of [REPAIR_REASON, exhaustedHeadVerdictReason(HEAD)]) {
test(`final completion during preflight refuses ${reason.split(':')[0]}`, () => {
  const f = fixture({ failed_at: null, failure_message: null, revision_ref: HEAD,
    rereview_requested_at: FAILED_AT, rereview_reason: reason });
  const rootDir = mkdtempSync(join(tmpdir(), 'final-completion-'));
  try {
    const reviewedHead = 'b'.repeat(40);
    const expected = f.read();
    const { bindings, selected } = claimBindings(f, route(f));
    const result = execute(`${snapshotAndRefund}\n${claimClosure}\n${custodyClaim}\nreturn result;`, {
      ...bindings, db: f.db, effectiveDomainId: 'code-pr', tenureReviewRequired: false,
      holdReleaseId: null, reviewerPoolConfig: { enabled: false }, explicitIntentForHead: () => null,
      claimWithExhaustedHeadMergeCustody, ROOT: rootDir, stmtGetReviewRow: { get: f.read },
      mergeCustodyBase: () => 'main', readDeliveredHead: () => reviewedHead,
      readFinalRemediationPush: () => ({
        status: 'completed', revisionRef: reviewedHead,
        closureHandoff: { reason: 'final-fix-all', headSha: reviewedHead },
        completion: { finalRemediationPush: true, workerPushedHeadSha: HEAD,
          finalRoundOutcome: { completed: true },
          workerPushProof: { method: 'git-cherry-replay', workerCommits: 1, producedAttestationId: 'fixture-produced' } },
        reReview: { requested: false, nextAction: { head: HEAD } },
      }),
    });
    assert.deepEqual(result, { reason: 'completed-final-remediation-closure' });
    assert.deepEqual(selected, []);
    assert.deepEqual(f.read(), expected);
  } finally {
    f.db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});
}

const unresolvedModelMessage = '[unknown] Command failed with code 1\n'
  + 'stderr tail:\n[reviewer-model-unresolved] governed model unavailable for worker-registry; '
  + 'worker registry requires async prefetch\nstdout tail:\nsynthetic reviewer startup';
for (const status of ['failed', 'pending']) {
  test(`PENDINGCLAIM-01 nested unresolved model failure claims: ${status}`, () => {
    const f = fixture({ review_status: status, failure_message: unresolvedModelMessage,
      review_attempts: 1 });
    try {
      const decision = route(f);
      assert.equal(decision.infraRecoveryClass, 'reviewer-model-unresolved');
      const { bindings, selected } = claimBindings(f, decision);
      const result = execute(`${claimClosure}\nreturn claimReviewer();`, bindings);
      assert.deepEqual(selected, ['stmtMarkInfraAutoRecoveryAttemptStarted']);
      assert.equal(result.changes, 1);
    } finally { f.db.close(); }
  });
}

for (const failureClass of INFRA_RECOVERABLE_FAILURE_CLASSES) {
  const message = failureClass === 'reviewer-command-failed'
    ? '[unknown] Command failed with code 1'
    : failureClass === 'github-review-create-transient'
      ? 'review-create HTTP 503'
      : `[${failureClass}] synthetic failure`;
  for (const status of ['failed', 'pending']) {
    for (const changed of [false, true]) {
      test(`all recoverable classes claim their snapshot: ${failureClass}, ${status}, changed=${changed}`, () => {
        const f = fixture({ review_status: status, failure_message: message });
        try {
          const decision = route(f);
          assert.equal(decision.infraRecoveryClass, failureClass);
          const { bindings, selected } = claimBindings(f, decision);
          if (changed) {
            // Keep the class, timestamp, head and status unchanged. Only the
            // exact message snapshot can reject this competing settlement.
            f.db.prepare('UPDATE reviewed_prs SET failure_message = ?')
              .run(`${message}\nsynthetic newer failure`);
          }
          // Bounce and token refresh retain their separate production CASes.
          // Still prove the infra CAS accepts every classifier result without
          // re-deciding its class, including these separately routed controls.
          const separateClaim = ['daemon-bounce', 'token-refresh-pending'].includes(failureClass);
          const claim = separateClaim
            ? bindings.stmtMarkInfraAutoRecoveryAttemptStarted.run(
              ATTEMPT_AT, 'replacement-session', HEAD, HEAD, 60000, ATTEMPT_AT,
              REPO, PR, bindings.current.failed_at, bindings.current.reviewer_head_sha,
              3, 0, bindings.current.failure_message)
            : execute(`${claimClosure}\nreturn claimReviewer();`, bindings);
          assert.equal(claim.changes, changed ? 0 : 1);
          assert.deepEqual(selected, ['stmtMarkInfraAutoRecoveryAttemptStarted']);
          assert.equal(f.read().infra_auto_recover_attempts, changed ? 0 : 1);
        } finally { f.db.close(); }
      });
    }
  }
}

test('invariant table covers every production claim branch, including unchanged controls', () => {
  const productionClaims = [...claimClosure.matchAll(/\b(stmt\w+)\.run\(/g)].map(match => match[1]);
  const covered = [...new Set([...cases.map(row => row[2]), 'stmtMarkAttemptStarted'])];
  assert.deepEqual(productionClaims.sort(), covered.sort());
});

for (const [name, message, expectedClaim] of cases) {
  for (const status of ['failed', 'pending']) {
    test(`terminal classifier/CAS invariant: ${name}, ${status}`, () => {
      const f = fixture({ review_status: status, failure_message: message,
        // Bounce recovery is uncharged; it must also accept zero attempts.
        review_attempts: name === 'daemon bounce' ? 0 : 1 });
      try {
        const decision = route(f);
        assert.equal(decision.inTerminalFailure, true);
        assert.equal(decision.reviewPopulationRetryable || decision.unknownFailureRetryable || Boolean(decision.infraRecoveryClass), true);
        const { bindings, selected } = claimBindings(f, decision);
        const result = execute(`${claimClosure}\nreturn claimReviewer();`, bindings);
        assert.deepEqual(selected, [expectedClaim]);
        assert.equal(result.changes, 1);
        const row = f.read();
        assert.equal(row.review_status, 'reviewing');
        assert.equal(row.reviewer_session_uuid, 'replacement-session');
        assert.equal(row.reviewer_pgid, null);
        assert.equal(row.failed_at, null);
        assert.equal(row.failure_message, null);
        // The claim never resets the same-head failure budget.
        assert.equal(row.review_attempts, name === 'daemon bounce' ? 0 : 1);
        assert.equal(execute(`${claimClosure}\nreturn claimReviewer();`, bindings).changes, 0,
          'the selected CAS cannot claim a second reviewer');
      } finally { f.db.close(); }
    });
  }
}

test('moved-head lease release selects the plain pending claim and resets attempts', () => {
  const f = fixture({ review_attempts: 3 });
  try {
    const head = 'b'.repeat(40);
    const decision = route(f, head);
    assert.equal(decision.inTerminalFailure, false);
    const { bindings, selected } = claimBindings(f, decision, head);
    assert.equal(execute(`${claimClosure}\nreturn claimReviewer();`, bindings).changes, 1);
    assert.deepEqual(selected, ['stmtMarkAttemptStarted']);
    assert.equal(f.read().review_attempts, 0);
    assert.equal(f.read().reviewer_head_sha, head);
  } finally { f.db.close(); }
});

test('unknown failure at the cap parks without claiming or charging another attempt', async () => {
  const f = fixture({ review_attempts: 3 });
  try {
    const decision = route(f);
    assert.equal(decision.unknownFailureClass, 'unknown');
    assert.equal(decision.unknownFailureRetryable, false);
    const parked = [];
    const watcherGeneration = { buildIdentity: 'fixture-build', configGeneration: 'fixture-config' };
    const finalizeSource = between('export function finalizePendingTerminalFailureState(',
      'const REVIEWER_WORKER_CLASS_BY_MODEL').replace('export ', '');
    const finalize = execute(`${finalizeSource}; return finalizePendingTerminalFailureState;`, {
      stmtFinalizePendingTerminalFailure: prepareFinalizePendingTerminalFailure(f.db),
    });
    await execute(`return (async () => { ${parkUnknown} })();`, {
      ...decision, current: f.read(), finalizePendingTerminalFailureState: finalize,
      parkExhaustedReview: async args => parked.push(args), ROOT: '/synthetic-root',
      repoPath: REPO, prNumber: PR, subject: { headSha: HEAD }, watcherGeneration,
      REVIEW_UNKNOWN_FAILURE_MAX_RETRIES: 3, deliverAlertFn: () => assert.fail('no live alert'),
    });
    assert.equal(parked.length, 1);
    assert.equal(parked[0].reason, 'unknown reviewer failure attempts=3/3');
    assert.deepEqual(parked[0].watcherGeneration, watcherGeneration);
    assert.equal(f.read().review_status, 'failed');
    assert.equal(f.read().review_attempts, 3);
    const { bindings } = claimBindings(f, decision);
    assert.equal(bindings.stmtMarkUnknownFailureRetryAttemptStarted.run(
      ATTEMPT_AT, 'replacement-session', HEAD, HEAD, 60000, ATTEMPT_AT, REPO, PR, HEAD, 3).changes, 0);
  } finally { f.db.close(); }
});

for (const field of [null, 'review_status', 'reviewer_session_uuid', 'failed_at']) {
  test(`zero-row CAS diagnostic: ${field || 'unchanged shape'}`, () => {
    const f = fixture();
    try {
      const { bindings } = claimBindings(f, route(f));
      // The real CAS refuses an unrecognized failure message. The
      // snapshot is deliberately stale in untested fields only for mismatch.
      const snapshot = f.read();
      f.db.prepare("UPDATE reviewed_prs SET failure_message = 'synthetic deterministic failure'").run();
      if (field) f.db.prepare(`UPDATE reviewed_prs SET ${field} = ?`).run(
        field === 'review_status' ? 'reviewing' : 'changed');
      const lines = [];
      const result = execute(`${claimClosure}\n${claimAndFailureLog}`, {
        ...bindings, current: snapshot, holdReleaseId: null, reviewerPoolConfig: { enabled: false },
        stmtGetReviewRow: { get: () => f.read() }, console: { log: line => lines.push(line) },
      });
      assert.equal(result.reason, 'claim-race-lost');
      assert.equal(lines.length, 1);
      if (field) assert.match(lines[0], /Lost claim race/);
      else assert.match(lines[0], /claim-shape-mismatch branch=unknown-failure status=pending/);
      assert.equal(f.read().review_attempts, 1);
    } finally { f.db.close(); }
  });
}

for (const [name, message, expectedClaim] of [
  ...cases,
  ['pending', null, 'stmtMarkAttemptStarted'],
]) {
  const unsupportedStatuses = ['reviewing', 'posted', 'failed-orphan', 'skipped',
    ...(name === 'pending' ? ['failed'] : []),
    ...(['pending', 'token refresh control'].includes(name) ? [] : ['pending-upstream'])];
  const unsupportedSnapshots = unsupportedStatuses.map(status => [status, { review_status: status }]);
  if (['pending', 'token refresh control', 'daemon bounce'].includes(name)) {
    unsupportedSnapshots.push(['merged pending', { pr_state: 'merged' }]);
  }
  if (name !== 'pending') {
    unsupportedSnapshots.push(['pending without failure timestamp', { failed_at: null }],
      ['pending with empty failure timestamp', { failed_at: '' }]);
  }
  if (!['pending', 'daemon bounce'].includes(name)) {
    unsupportedSnapshots.push(['pending without reviewer head', { reviewer_head_sha: null }]);
  }
  for (const [shape, overrides] of unsupportedSnapshots) {
    test(`PENDINGCLAIM-02 non-claimable snapshot: ${name}, ${shape}`, () => {
      const f = fixture({ failure_message: message });
      try {
        // Keep the branch decision, then supply a snapshot that its CAS does
        // not target. This also models queue admission outliving a claim.
        const decision = route(f);
        f.db.prepare(`UPDATE reviewed_prs SET ${Object.keys(overrides).map(field => `${field} = ?`).join(', ')}`)
          .run(...Object.values(overrides));
        const snapshot = f.read();
        const { bindings, selected } = claimBindings(f, decision);
        const lines = [];
        const result = execute(`${claimClosure}\n${claimAndFailureLog}`, {
          ...bindings, holdReleaseId: null, reviewerPoolConfig: { enabled: false },
          stmtGetReviewRow: { get: () => f.read() }, console: { log: line => lines.push(line) },
        });
        assert.deepEqual(selected, [expectedClaim]);
        assert.deepEqual(result, { dispatched: false, reason: 'claim-race-lost' });
        assert.equal(lines.length, 1);
        assert.match(lines[0], /Lost claim race.*non-claimable state\)\. Skipping\.$/);
        assert.ok(lines[0].includes(`snapshot_status=${snapshot.review_status}`));
        assert.doesNotMatch(lines[0], /claim-shape-mismatch/);
        assert.deepEqual(f.read(), snapshot, 'the refused claim changes no row fields');
      } finally { f.db.close(); }
    });
  }
  const supportedStatuses = name === 'pending' ? ['pending', 'pending-upstream']
    : name === 'token refresh control' ? ['failed', 'pending', 'pending-upstream'] : ['failed', 'pending'];
  for (const status of supportedStatuses) {
    test(`PENDINGCLAIM-02 unchanged target shape still signals mismatch: ${name}, ${status}`, () => {
      const f = fixture({ failure_message: message });
      try {
        const decision = route(f);
        f.db.prepare('UPDATE reviewed_prs SET review_status = ?').run(status);
        // Refuse the real production CAS without altering the target snapshot.
        f.db.exec(`CREATE TRIGGER refuse_claim BEFORE UPDATE ON reviewed_prs
          BEGIN SELECT RAISE(IGNORE); END`);
        const snapshot = f.read();
        const { bindings, selected } = claimBindings(f, decision);
        const lines = [];
        const result = execute(`${claimClosure}\n${claimAndFailureLog}`, {
          ...bindings, holdReleaseId: null, reviewerPoolConfig: { enabled: false },
          stmtGetReviewRow: { get: () => f.read() }, console: { log: line => lines.push(line) },
        });
        assert.deepEqual(selected, [expectedClaim]);
        assert.deepEqual(result, { dispatched: false, reason: 'claim-race-lost' });
        assert.equal(lines.length, 1);
        assert.match(lines[0], /claim-shape-mismatch branch=/);
        assert.ok(lines[0].includes(`status=${status}`));
        assert.deepEqual(f.read(), snapshot);
      } finally { f.db.close(); }
    });
  }
}

for (const [branch, status] of ['pending', 'token-refresh'].flatMap(branch =>
  ['pending', 'pending-upstream'].map(status => [branch, status]))) {
  test(`PENDINGCLAIM-02 ${branch} CAS targets moved-head ${status} snapshots`, () => {
    const f = fixture({ failure_message: branch === 'token-refresh'
      ? '[token-refresh-pending] synthetic hold' : null });
    try {
      // Token-refresh admission can outlive a head move. Its WHERE parameters
      // fence the captured row head, while SET records the new reviewer head.
      const head = 'b'.repeat(40);
      const decision = branch === 'token-refresh' ? route(f) : route(f, head);
      f.db.prepare('UPDATE reviewed_prs SET review_status = ?').run(status);
      const { bindings, selected } = claimBindings(f, decision, head);
      const snapshot = f.read();
      const expectedClaim = branch === 'token-refresh'
        ? 'stmtMarkTokenRefreshRecoveryAttemptStarted' : 'stmtMarkAttemptStarted';
      const run = code => execute(code, {
        ...bindings, holdReleaseId: null, reviewerPoolConfig: { enabled: false },
        stmtGetReviewRow: { get: () => f.read() }, console: { log: line => lines.push(line) },
      });
      const lines = [];
      // A forced zero-row result on this claimable snapshot must still expose
      // a genuine mismatch; an active-head equality guard would hide it.
      f.db.exec(`CREATE TRIGGER refuse_claim BEFORE UPDATE ON reviewed_prs
        BEGIN SELECT RAISE(IGNORE); END`);
      assert.deepEqual(run(`${claimClosure}\n${claimAndFailureLog}`),
        { dispatched: false, reason: 'claim-race-lost' });
      assert.deepEqual(lines, [
        `[watcher] claim-shape-mismatch branch=${branch} status=${status} repo=${REPO} pr=${PR}`,
      ]);
      assert.deepEqual(f.read(), snapshot);
      f.db.exec('DROP TRIGGER refuse_claim');
      assert.equal(run(`${claimClosure}\nreturn claimReviewer();`).changes, 1);
      assert.deepEqual(selected, [expectedClaim, expectedClaim]);
      assert.equal(f.read().reviewer_head_sha, head);
      assert.equal(f.read().review_status, 'reviewing');
      assert.equal(f.read().review_attempts, branch === 'pending' && status === 'pending' ? 0 : 1);
    } finally { f.db.close(); }
  });
}

// Keep admission fixed while varying the captured row: queueing can outlive
// admission. Run the exact production claim closure with its prepared CASes,
// then evaluate the exact diagnostic on the pre-claim snapshot.
for (const [name, message, expectedClaim] of [
  ...cases,
  ['pending', null, 'stmtMarkAttemptStarted'],
]) {
  test(`PENDINGCLAIM-03 snapshot/CAS parity: ${name}`, () => {
    const f = fixture({ failure_message: message }, { nullableStates: true });
    try {
      const decision = route(f);
      const original = f.read();
      const fields = ['review_status', 'pr_state', 'failed_at', 'reviewer_head_sha',
        'review_attempts', 'infra_auto_recover_attempts', 'review_population_retry_attempts',
        'review_population_retry_head_sha', 'failure_message'];
      const reset = f.db.prepare(`UPDATE reviewed_prs SET ${fields.map(field => `${field} = ?`).join(', ')}`);
      const budgets = [
        { review_attempts: 0 },
        { review_attempts: 1 },
        { review_attempts: 3, infra_auto_recover_attempts: 3,
          review_population_retry_attempts: 1, review_population_retry_head_sha: HEAD },
        { review_attempts: 4, infra_auto_recover_attempts: 4,
          review_population_retry_attempts: 2, review_population_retry_head_sha: 'b'.repeat(40) },
      ];
      let checked = 0;
      for (const review_status of ['pending', 'pending-upstream', 'failed', 'reviewing', 'posted', 'failed-orphan', 'skipped', null]) {
        for (const pr_state of ['open', null, 'closed', 'merged']) {
          for (const failed_at of [FAILED_AT, null, '']) {
            for (const reviewer_head_sha of [HEAD, 'b'.repeat(40), null, '']) {
              for (const budget of budgets) {
                const row = { ...original, review_status, pr_state, failed_at, reviewer_head_sha, ...budget };
                reset.run(...fields.map(field => row[field]));
                const { bindings, selected } = claimBindings(f, decision);
                const claimable = execute(`${claimClosure}\n${snapshotDiagnostic}\nreturn stillClaimable;`, bindings);
                const result = execute(`${claimClosure}\nreturn claimReviewer();`, bindings);
                assert.deepEqual(selected, [expectedClaim]);
                assert.equal(claimable, result.changes === 1, JSON.stringify({ name, ...row }));
                if (!claimable) assert.deepEqual(f.read(), bindings.current, 'refused CAS leaves row unchanged');
                checked++;
              }
            }
          }
        }
      }
      assert.equal(checked, 1536);
      // Message fences and the infra cascade bypass are also part of WHERE.
      for (const failure_message of [message, null, '', '[other] Command failed with code 1',
        'COMMAND EXITED WITH CODE 1', '[UNKNOWN] non-zero exit code 1', 'non-zero exit 1',
        'no GitHub review was found', 'generated but not posted',
        'broker claude reviewer token expires too soon for subprocess handoff']) {
        for (const cascadeRetryDue of [false, true]) {
          const row = { ...original, failure_message, infra_auto_recover_attempts: 3 };
          reset.run(...fields.map(field => row[field]));
          const { bindings } = claimBindings(f, decision);
          bindings.cascadeRetryDue = cascadeRetryDue;
          const claimable = execute(`${claimClosure}\n${snapshotDiagnostic}\nreturn stillClaimable;`, bindings);
          const result = execute(`${claimClosure}\nreturn claimReviewer();`, bindings);
          assert.equal(claimable, result.changes === 1, JSON.stringify({ name, failure_message, cascadeRetryDue }));
        }
      }
    } finally { f.db.close(); }
  });
}

// PENDINGCLAIM-04: the snapshot is read before the reviewer dispatch wait. A
// PR that merges during that wait is correctly refused by its CAS; the
// diagnostic must judge the re-read row, not the stale open snapshot.
const lostRaceLine = status => `[watcher] Lost claim race on ${REPO}#${PR} snapshot_status=${status}`
  + ' — another watcher is handling this PR (or its row is now in a non-claimable state). Skipping.';
for (const [name, message, expectedClaim] of [
  ...cases.filter(([name]) => ['daemon bounce', 'token refresh control'].includes(name)),
  ['pending', null, 'stmtMarkAttemptStarted'],
]) {
  test(`PENDINGCLAIM-04 merge during the reviewer wait logs a lost race: ${name}`, () => {
    const f = fixture({ failure_message: message });
    try {
      const { bindings, selected } = claimBindings(f, route(f));
      const snapshot = bindings.current;
      assert.equal(snapshot.pr_state, 'open');
      // The lifecycle sync records the merge after the snapshot, before the CAS.
      f.db.prepare("UPDATE reviewed_prs SET pr_state = 'merged'").run();
      const lines = [];
      const result = execute(`${claimClosure}\n${claimAndFailureLog}`, {
        ...bindings, holdReleaseId: null, reviewerPoolConfig: { enabled: false },
        stmtGetReviewRow: { get: () => f.read() }, console: { log: line => lines.push(line) },
      });
      assert.deepEqual(selected, [expectedClaim]);
      assert.deepEqual(result, { dispatched: false, reason: 'claim-race-lost' });
      assert.deepEqual(lines, [lostRaceLine('pending')]);
      assert.deepEqual(f.read(), { ...snapshot, pr_state: 'merged' }, 'the real CAS refused the merged row');
    } finally { f.db.close(); }
  });
}

for (const [name, message, expectedClaim, branch] of [
  ...cases.map(([name, message, claim]) => [name, message, claim, {
    unknown: 'unknown-failure', population: 'review-population', infra: 'infra',
    'tagged command failure': 'infra', 'daemon bounce': 'daemon-bounce',
    'token refresh control': 'token-refresh',
  }[name]]),
  ['pending', null, 'stmtMarkAttemptStarted', 'pending'],
]) {
  test(`PENDINGCLAIM-04 unchanged claimable re-read after a zero-change CAS signals mismatch: ${name}`, () => {
    const f = fixture({ failure_message: message });
    try {
      const { bindings, selected } = claimBindings(f, route(f));
      const snapshot = bindings.current;
      const lines = [];
      const result = execute(`${claimClosure}\n${claimAndFailureLog}`, {
        ...bindings,
        // Force the zero-change result the regression signal exists to catch.
        [expectedClaim]: { run() { selected.push(expectedClaim); return { changes: 0 }; } },
        holdReleaseId: null, reviewerPoolConfig: { enabled: false },
        stmtGetReviewRow: { get: () => f.read() }, console: { log: line => lines.push(line) },
      });
      assert.deepEqual(selected, [expectedClaim]);
      assert.deepEqual(result, { dispatched: false, reason: 'claim-race-lost' });
      assert.deepEqual(lines, [
        `[watcher] claim-shape-mismatch branch=${branch} status=pending repo=${REPO} pr=${PR}`,
      ]);
      assert.deepEqual(f.read(), snapshot);
    } finally { f.db.close(); }
  });
}

for (const name of ['UnknownFailure', 'ReviewPopulation', 'InfraAutoRecovery', 'DaemonBounceRecovery']) {
  test(`retry shape refuses ordinary pending and changed-head lease release: ${name}`, () => {
    const message = cases.find(row => row[2] === `stmtMark${name}${name.includes('Recovery') ? '' : 'Retry'}AttemptStarted`)?.[1];
    assert.ok(message);
    for (const overrides of [{ failed_at: null }, { review_attempts: 0 }, { reviewer_head_sha: 'b'.repeat(40) }]) {
      // Zero-attempt bounce is deliberately terminal, covered in the invariant.
      if (name === 'DaemonBounceRecovery' && overrides.review_attempts === 0) continue;
      const f = fixture({ failure_message: message, ...overrides });
      try {
        assert.equal(f.predicate(f.read(), HEAD), false);
      } finally { f.db.close(); }
    }
  });
}
