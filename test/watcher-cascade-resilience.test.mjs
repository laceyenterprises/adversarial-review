import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import Database from 'better-sqlite3';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { ensureReviewStateSchema } from '../src/review-state.mjs';
import { reviewerSignalAwareFailureClass } from '../src/adapters/reviewer-runtime/cli-direct/index.mjs';
import {
  CASCADE_FAILURE_CAP,
  PROVIDER_OVERLOADED_FAILURE_CLASS,
  REVIEWER_EMPTY_OUTPUT_FAILURE_CLASS,
  classifyReviewerFailure,
  clearCascadeState,
  readReviewerCredentialOutage,
  getCascadeStatePath,
  isReviewerSubprocessTimeout,
  markCascadeCapExhaustedAlerted,
  readCascadeState,
  recordCascadeFailure,
  releaseReviewerCredentialProbe,
  recordReviewerCredentialFailure,
  shouldBackoffReviewerSpawn,
  shouldPauseReviewerModel,
} from '../src/reviewer-cascade.mjs';
import {
  prepareMarkPosted,
  prepareMarkInfraAutoRecoveryAttemptStarted,
  prepareMarkReviewerCredentialOutage,
  prepareMarkTokenRefreshHold,
  preparePromoteReviewerCredentialOutage,
  prepareRearmReviewerCredentialOutage,
} from '../src/review-state-statements.mjs';
import {
  probeRoutingTierReadiness,
  recordSuccessfulReviewCycleVerdict,
  resolveReviewerIdentity,
  selectReviewerRouteForAttempt,
  settleReviewerAttempt,
} from '../src/watcher.mjs';

const execFileAsync = promisify(execFile);
const originalHqRoot = process.env.HQ_ROOT;
const testHqRoot = mkdtempSync(path.join(tmpdir(), 'watcher-cascade-hq-'));

before(() => {
  process.env.HQ_ROOT = testHqRoot;
});

after(() => {
  if (originalHqRoot === undefined) {
    delete process.env.HQ_ROOT;
  } else {
    process.env.HQ_ROOT = originalHqRoot;
  }
  rmSync(testHqRoot, { recursive: true, force: true });
});

function setupFixture() {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'watcher-cascade-'));
  mkdirSync(path.join(rootDir, 'data'), { recursive: true });
  const db = new Database(path.join(rootDir, 'data', 'reviews.db'));
  ensureReviewStateSchema(db);
  db.prepare(
    'INSERT INTO reviewed_prs (repo, pr_number, reviewed_at, reviewer, pr_state, review_status, review_attempts) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(
    'laceyenterprises/adversarial-review',
    195,
    '2026-05-04T07:00:00.000Z',
    'claude',
    'open',
    'pending',
    0
  );
  return { rootDir, db };
}

function setupLegacyNullableCounterFixture() {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'watcher-cascade-legacy-null-'));
  mkdirSync(path.join(rootDir, 'data'), { recursive: true });
  const db = new Database(path.join(rootDir, 'data', 'reviews.db'));
  db.prepare(
    `CREATE TABLE reviewed_prs (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       repo TEXT NOT NULL,
       pr_number INTEGER NOT NULL,
       reviewed_at TEXT,
       reviewer TEXT,
       pr_state TEXT,
       review_status TEXT,
       review_attempts INTEGER,
       failed_at TEXT,
       failure_message TEXT,
       infra_auto_recover_attempts INTEGER,
       reviewer_session_uuid TEXT,
       reviewer_pgid INTEGER
     )`
  ).run();
  db.prepare(
    'INSERT INTO reviewed_prs (repo, pr_number, reviewed_at, reviewer, pr_state, review_status, review_attempts, infra_auto_recover_attempts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    'laceyenterprises/adversarial-review',
    195,
    '2026-05-04T07:00:00.000Z',
    'claude',
    'open',
    'reviewing',
    0,
    null
  );
  return { rootDir, db };
}

const stmtMarkCascadeFailed = (db) => db.prepare(
  "UPDATE reviewed_prs SET review_status = 'failed', failed_at = ?, failure_message = ? WHERE repo = ? AND pr_number = ?"
);
const stmtMarkPendingUpstream = (db) => db.prepare(
  "UPDATE reviewed_prs SET review_status = 'pending-upstream', failed_at = ?, failure_message = ?, reviewer_session_uuid = NULL, reviewer_pgid = NULL, infra_auto_recover_attempts = COALESCE(infra_auto_recover_attempts, 0) + 1 WHERE repo = ? AND pr_number = ?"
);
const stmtMarkBugFailed = (db) => db.prepare(
  "UPDATE reviewed_prs SET review_status = 'failed', failed_at = ?, failure_message = ?, review_attempts = review_attempts + 1 WHERE repo = ? AND pr_number = ?"
);

test('cascade simulator backs off and does not increment attempt counter', () => {
  const { rootDir, db } = setupFixture();
  try {
    const failedAt = '2026-05-04T07:10:00.000Z';
    const cascadeState = recordCascadeFailure(rootDir, {
      repo: 'laceyenterprises/adversarial-review',
      prNumber: 195,
      failedAt,
    });
    stmtMarkCascadeFailed(db).run(
      failedAt,
      'All upstream attempts failed in LiteLLM reviewer lane.',
      'laceyenterprises/adversarial-review',
      195
    );

    const row = db.prepare(
      'SELECT review_status, review_attempts, failed_at FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get('laceyenterprises/adversarial-review', 195);

    assert.equal(classifyReviewerFailure('All upstream attempts failed', 1), 'cascade');
    assert.equal(row.review_status, 'failed');
    assert.equal(row.review_attempts, 0, 'cascade retries must not burn the normal attempt counter');
    assert.equal(row.failed_at, failedAt);
    assert.equal(cascadeState.consecutiveTransientFailures, 1);
    assert.equal(cascadeState.backoffMinutes, 1);
    assert.equal(cascadeState.nextRetryAfter, '2026-05-04T07:11:00.000Z');
    assert.equal(
      shouldBackoffReviewerSpawn(rootDir, {
        repo: 'laceyenterprises/adversarial-review',
        prNumber: 195,
        now: '2026-05-04T07:10:30.000Z',
      }).shouldBackoff,
      true
    );
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('routing-tier probe failures settle through cascade backoff without burning attempts', async () => {
  const { rootDir, db } = setupFixture();
  try {
    const probe = await probeRoutingTierReadiness({
      env: { WATCHER_ROUTING_TIER_READINESS_PROBE_DISABLED: '' },
      fetchFn: async () => ({ status: 503, ok: false }),
    });
    assert.equal(probe.ready, false);
    assert.equal(probe.failureClass, 'cascade');

    settleReviewerAttempt({
      rootDir,
      repoPath: 'laceyenterprises/adversarial-review',
      prNumber: 195,
      result: {
        ok: false,
        failureClass: probe.failureClass,
        error: probe.failureMessage,
      },
      failureAt: '2026-05-04T07:10:00.000Z',
      maxRemediationRounds: 2,
      statements: {
        markPosted: db.prepare(
          "UPDATE reviewed_prs SET review_status = 'posted', reviewed_at = ? WHERE repo = ? AND pr_number = ?"
        ),
        markFailed: stmtMarkBugFailed(db),
        releaseReviewLease: stmtMarkCascadeFailed(db),
        markCascadeFailed: stmtMarkCascadeFailed(db),
        markPendingUpstream: stmtMarkPendingUpstream(db),
        getReviewRow: db.prepare(
          'SELECT review_status, review_attempts, failed_at, failure_message FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
        ),
      },
    });

    const row = db.prepare(
      'SELECT review_status, review_attempts, failed_at, failure_message, infra_auto_recover_attempts FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get('laceyenterprises/adversarial-review', 195);
    assert.equal(row.review_status, 'pending-upstream');
    assert.equal(row.review_attempts, 0);
    assert.equal(row.infra_auto_recover_attempts, 1);
    assert.equal(row.failed_at, '2026-05-04T07:10:00.000Z');
    assert.match(row.failure_message, /^\[cascade\] Routing-tier readiness probe returned HTTP 503\./);

    const cascadeState = readCascadeState(rootDir, {
      repo: 'laceyenterprises/adversarial-review',
      prNumber: 195,
    });
    assert.equal(cascadeState?.consecutiveTransientFailures, 1);
    assert.equal(cascadeState?.lastFailureReason, 'Routing-tier readiness probe returned HTTP 503.');
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('transient settlement requires getReviewRow so the infra cap cannot fail open', () => {
  const { rootDir, db } = setupFixture();
  try {
    assert.throws(
      () => settleReviewerAttempt({
        rootDir,
        repoPath: 'laceyenterprises/adversarial-review',
        prNumber: 195,
        result: {
          ok: false,
          failureClass: 'cascade',
          error: 'Routing-tier readiness probe failed',
        },
        failureAt: '2026-05-04T07:10:00.000Z',
        maxRemediationRounds: 2,
        statements: {
          markPosted: db.prepare(
            "UPDATE reviewed_prs SET review_status = 'posted', reviewed_at = ? WHERE repo = ? AND pr_number = ?"
          ),
          markFailed: stmtMarkBugFailed(db),
          releaseReviewLease: stmtMarkCascadeFailed(db),
          markCascadeFailed: stmtMarkCascadeFailed(db),
          markPendingUpstream: stmtMarkPendingUpstream(db),
        },
      }),
      /getReviewRow/
    );

    const row = db.prepare(
      'SELECT review_status, infra_auto_recover_attempts FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get('laceyenterprises/adversarial-review', 195);
    assert.equal(row.review_status, 'pending');
    assert.equal(row.infra_auto_recover_attempts, 0);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('transient settlement increments legacy NULL infra counters', () => {
  const { rootDir, db } = setupLegacyNullableCounterFixture();
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 195;

    settleReviewerAttempt({
      rootDir,
      repoPath: repo,
      prNumber,
      result: {
        ok: false,
        failureClass: 'cascade',
        error: 'Routing-tier readiness probe failed',
      },
      failureAt: '2026-05-04T07:10:00.000Z',
      maxRemediationRounds: 2,
      statements: {
        markPosted: db.prepare(
          "UPDATE reviewed_prs SET review_status = 'posted', reviewed_at = ? WHERE repo = ? AND pr_number = ?"
        ),
        markFailed: stmtMarkBugFailed(db),
        releaseReviewLease: stmtMarkCascadeFailed(db),
        markCascadeFailed: stmtMarkCascadeFailed(db),
        markPendingUpstream: stmtMarkPendingUpstream(db),
        getReviewRow: db.prepare(
          'SELECT review_status, review_attempts, failed_at, failure_message, infra_auto_recover_attempts FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
        ),
      },
      log: { warn() {} },
    });

    const row = db.prepare(
      'SELECT review_status, infra_auto_recover_attempts FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get(repo, prNumber);
    assert.equal(row.review_status, 'pending-upstream');
    assert.equal(row.infra_auto_recover_attempts, 1);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('routing-tier probe failures stay reclaimable until infra cap is exhausted', async () => {
  const { rootDir, db } = setupFixture();
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 195;
    const statements = {
      markPosted: db.prepare(
        "UPDATE reviewed_prs SET review_status = 'posted', reviewed_at = ? WHERE repo = ? AND pr_number = ?"
      ),
      markFailed: stmtMarkBugFailed(db),
      releaseReviewLease: stmtMarkCascadeFailed(db),
      markCascadeFailed: stmtMarkCascadeFailed(db),
      markPendingUpstream: stmtMarkPendingUpstream(db),
      getReviewRow: db.prepare(
        'SELECT review_status, review_attempts, failed_at, failure_message, infra_auto_recover_attempts FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
      ),
    };

    for (let attempt = 0; attempt < 3; attempt += 1) {
      db.prepare("UPDATE reviewed_prs SET review_status = 'reviewing' WHERE repo = ? AND pr_number = ?")
        .run(repo, prNumber);
      settleReviewerAttempt({
        rootDir,
        repoPath: repo,
        prNumber,
        result: {
          ok: false,
          failureClass: 'cascade',
          error: 'Routing-tier readiness probe failed (UND_ERR_SOCKET)',
        },
        failureAt: `2026-05-04T07:1${attempt}:00.000Z`,
        maxRemediationRounds: 2,
        statements,
      });
      const row = statements.getReviewRow.get(repo, prNumber);
      assert.equal(row.review_status, 'pending-upstream');
      assert.equal(row.review_attempts, 0);
      assert.equal(row.infra_auto_recover_attempts, attempt + 1);
    }

    db.prepare("UPDATE reviewed_prs SET review_status = 'reviewing' WHERE repo = ? AND pr_number = ?")
      .run(repo, prNumber);
    settleReviewerAttempt({
      rootDir,
      repoPath: repo,
      prNumber,
      result: {
        ok: false,
        failureClass: 'cascade',
        error: 'Routing-tier readiness probe failed (UND_ERR_SOCKET)',
        stdoutTail: '{"status":"failed"}',
      },
      failureAt: '2026-05-04T07:13:00.000Z',
      maxRemediationRounds: 2,
      statements,
    });

    const terminal = statements.getReviewRow.get(repo, prNumber);
    assert.equal(terminal.review_status, 'failed');
    assert.equal(terminal.infra_auto_recover_attempts, 3);
    assert.match(terminal.failure_message, /infra auto-recovery cap exhausted/);
    assert.match(terminal.failure_message, /stdout tail:\n\{"status":"failed"\}\nSystem: infra auto-recovery cap exhausted/);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('routing-tier probe failure over cap is labeled as repeat exhaustion', () => {
  const { rootDir, db } = setupFixture();
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 195;
    db.prepare(
      'UPDATE reviewed_prs SET review_status = ?, infra_auto_recover_attempts = ? WHERE repo = ? AND pr_number = ?'
    ).run('reviewing', 4, repo, prNumber);
    const statements = {
      markPosted: db.prepare(
        "UPDATE reviewed_prs SET review_status = 'posted', reviewed_at = ? WHERE repo = ? AND pr_number = ?"
      ),
      markFailed: stmtMarkBugFailed(db),
      releaseReviewLease: stmtMarkCascadeFailed(db),
      markCascadeFailed: stmtMarkCascadeFailed(db),
      markPendingUpstream: stmtMarkPendingUpstream(db),
      getReviewRow: db.prepare(
        'SELECT review_status, review_attempts, failed_at, failure_message, infra_auto_recover_attempts FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
      ),
    };

    settleReviewerAttempt({
      rootDir,
      repoPath: repo,
      prNumber,
      result: {
        ok: false,
        failureClass: 'cascade',
        error: 'Routing-tier readiness probe failed (UND_ERR_SOCKET)',
      },
      failureAt: '2026-05-04T07:13:00.000Z',
      maxRemediationRounds: 2,
      statements,
      log: { warn() {} },
    });

    const terminal = statements.getReviewRow.get(repo, prNumber);
    assert.equal(terminal.review_status, 'failed');
    assert.equal(terminal.infra_auto_recover_attempts, 4);
    assert.match(terminal.failure_message, /REPEAT infra auto-recovery cap exhaustion after reset/);
    assert.match(terminal.failure_message, /4\/3/);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('bug simulator counts normally and does not create cascade state', () => {
  const { rootDir, db } = setupFixture();
  try {
    const failedAt = '2026-05-04T07:12:00.000Z';
    stmtMarkBugFailed(db).run(
      failedAt,
      'spawn reviewer failed: cannot find reviewer binary',
      'laceyenterprises/adversarial-review',
      195
    );

    const row = db.prepare(
      'SELECT review_status, review_attempts, failed_at, failure_message FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get('laceyenterprises/adversarial-review', 195);

    assert.equal(classifyReviewerFailure('cannot find reviewer binary', 127), 'bug');
    assert.equal(classifyReviewerFailure('spawn failed', null, 'ENOENT'), 'bug');
    assert.equal(row.review_status, 'failed');
    assert.equal(row.review_attempts, 1);
    assert.equal(row.failed_at, failedAt);
    assert.match(row.failure_message, /cannot find/i);
    assert.equal(readCascadeState(rootDir, {
      repo: 'laceyenterprises/adversarial-review',
      prNumber: 195,
    }), null);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('rate-limit and 5xx heuristics distinguish real 429s from cascades', () => {
  assert.equal(
    classifyReviewerFailure('RateLimitError: rate_limit_exceeded for current quota window', 1),
    'unknown'
  );
  assert.equal(
    classifyReviewerFailure(
      `model=claude
{"api_error_status":429,"result":"API Error: Request rejected (429) · This request would exceed your account's rate limit. Please try again later."}`,
      1,
    ),
    'quota-exhausted'
  );
  assert.equal(
    classifyReviewerFailure('API Error 529: provider overloaded; please retry later', 1),
    PROVIDER_OVERLOADED_FAILURE_CLASS
  );
  assert.equal(
    classifyReviewerFailure(
      'Gemini credential checkout busy: shared credential lease still busy after 300000ms',
      1
    ),
    PROVIDER_OVERLOADED_FAILURE_CLASS
  );
  assert.equal(
    classifyReviewerFailure('upstream retry exhausted after HTTP/1.1 503 from LiteLLM', 1),
    'cascade'
  );
});

test('reviewer failure classification uses provider response carried on stdout', () => {
  assert.equal(
    classifyReviewerFailure(
      'Command failed with code 1\n{"error":{"status":"RESOURCE_EXHAUSTED","message":"quota exceeded"}}',
      1,
    ),
    'quota-exhausted',
  );
});

test('attestation signing failures are classified without GitHub-post masking', () => {
  assert.equal(
    classifyReviewerFailure(
      '[reviewer] GITHUB POST FAILED for laceyenterprises/agent-os#6117: Command failed: hq attest sign\n' +
        'connect ECONNREFUSED 127.0.0.1:8002',
      1
    ),
    'hcp-unavailable'
  );
  assert.equal(
    classifyReviewerFailure('reviewed attestation signature verification failed after hq attest sign', 1),
    'attestation-sign-failed'
  );
});

test('reviewer subprocess timeouts get a distinct failure class', async () => {
  await assert.rejects(
    execFileAsync(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 10_000)'],
      { timeout: 50, killSignal: 'SIGTERM' }
    ),
    (err) => {
      assert.equal(err.killed, true);
      assert.equal(err.signal, 'SIGTERM');
      assert.equal(err.code, null);
      assert.equal(isReviewerSubprocessTimeout(err, { killSignal: 'SIGTERM' }), true);
      assert.equal(
        classifyReviewerFailure(
          err.stderr || err.message,
          err.exitCode ?? err.code,
          err.code,
          err
        ),
        'reviewer-timeout'
      );
      return true;
    }
  );
});

test('reviewer timeout stderr is not folded into cascade failures', () => {
  assert.equal(
    classifyReviewerFailure('Anthropic CLI error: command timed out after 600000ms', 1),
    'reviewer-timeout'
  );
  assert.equal(
    classifyReviewerFailure('Claude review failed: Command no output for 900000ms', 1),
    'reviewer-timeout'
  );
});

test('cascade markers win over wrapped reviewer timeout stderr', () => {
  assert.equal(
    classifyReviewerFailure(
      'LiteLLM retry pool: all upstream attempts failed after command timed out after 600000ms',
      1
    ),
    'cascade'
  );
});

test('unauthorized traces do not mask cascade or become oauth-broken without OAuth context', () => {
  assert.equal(
    classifyReviewerFailure('HTTP 401 Unauthorized while fetching repository metadata', 1),
    'unknown'
  );
  assert.equal(
    classifyReviewerFailure('HTTP 401 Unauthorized\nLiteLLM retry pool: all upstream attempts failed', 1),
    'cascade'
  );
});

test('OAuth-adjacent reviewer failures classify as oauth-broken near stderr end', () => {
  assert.equal(
    classifyReviewerFailure('reviewer stderr\nOAuth expired', 1),
    'oauth-broken'
  );
  assert.equal(
    classifyReviewerFailure('reviewer stderr\nnot logged in', 1),
    'oauth-broken'
  );
});

test('Codex reconnect exhaustion is transport failure, not oauth-broken', () => {
  const exactStdout = '{"type":"error","message":"Reconnecting... 2/5 (stream disconnected …"}';
  assert.equal(classifyReviewerFailure(exactStdout, 1), 'provider-overloaded');
});

test('OAuth detection is anchored to auth context across the full stderr', () => {
  assert.equal(
    classifyReviewerFailure(
      [
        'Not logged in',
        'retrying reviewer startup',
        'retrying reviewer startup',
        'retrying reviewer startup',
        'retrying reviewer startup',
        'retrying reviewer startup',
        'retrying reviewer startup',
        'retrying reviewer startup',
      ].join('\n'),
      1
    ),
    'oauth-broken'
  );
  assert.equal(
    classifyReviewerFailure('database authentication failed', 1),
    'unknown'
  );
  assert.equal(
    classifyReviewerFailure('ssh authorization failed', 1),
    'unknown'
  );
});

test('oauth-broken wins over cascade when both signals are present in a retry storm', () => {
  // Cascade is often the symptom of OAuth failure (LiteLLM retries on 401,
  // declares the pool exhausted). Bucketing as 'cascade' would silence the
  // more actionable oauth-broken alert that prompts an operator to rotate
  // the token. PR #89 finding #3 directed flipping the precedence.
  assert.equal(
    classifyReviewerFailure('OAuth token expired\nLiteLLM retry pool: all upstream attempts failed', 1),
    'oauth-broken'
  );
});

test('launchctl bootstrap errors get a distinct failure class', () => {
  assert.equal(
    classifyReviewerFailure(
      'LaunchctlSessionError: Claude launchctl session bootstrap failed: Command failed: /bin/launchctl asuser 501 /usr/bin/env -u ANTHROPIC_API_KEY /opt/homebrew/bin/claude auth status',
      1
    ),
    'launchctl-bootstrap'
  );
  assert.equal(
    classifyReviewerFailure(
      'Reason: [OAuth] claude credentials unavailable: Claude auth probe failed: Could not switch to audit session 0x18757: 1: Operation not permitted',
      1
    ),
    'launchctl-bootstrap'
  );
});

test('launchctl bootstrap classification requires launchctl and error on the same stderr line', () => {
  assert.equal(
    classifyReviewerFailure(
      'debug: checked launchctl auth wrapper\nreviewer stderr: input/output error from model stream',
      1
    ),
    'unknown'
  );
  assert.equal(
    classifyReviewerFailure(
      'Command failed: /bin/launchctl asuser 501 /opt/homebrew/bin/claude auth status: input/output error',
      1
    ),
    'launchctl-bootstrap'
  );
});

test('launchctl bootstrap classification ignores benign gui domain references', () => {
  assert.equal(
    classifyReviewerFailure(
      'doctor: launchctl print gui/501/com.lacey.reviewer completed successfully',
      0
    ),
    'unknown'
  );
});

test('reviewer controller aborts do not engage cascade backoff', () => {
  const abortErr = Object.assign(new Error('The operation was aborted'), {
    code: 'ABORT_ERR',
    killed: true,
    signal: 'SIGTERM',
  });

  assert.equal(isReviewerSubprocessTimeout(abortErr, { killSignal: 'SIGTERM' }), false);
  assert.equal(
    classifyReviewerFailure(abortErr.message, null, abortErr.code, abortErr),
    'unknown'
  );
});

test('externally signalled reviewer subprocesses still preserve killed semantics', () => {
  const externalKillErr = Object.assign(new Error('killed by operator'), {
    code: null,
    killed: true,
    signal: 'SIGTERM',
  });

  assert.equal(isReviewerSubprocessTimeout(externalKillErr, { killSignal: 'SIGTERM' }), true);
});

test('recovery clears cascade state after a successful review', () => {
  const { rootDir, db } = setupFixture();
  try {
    recordCascadeFailure(rootDir, {
      repo: 'laceyenterprises/adversarial-review',
      prNumber: 195,
      failedAt: '2026-05-04T07:10:00.000Z',
    });
    clearCascadeState(rootDir, {
      repo: 'laceyenterprises/adversarial-review',
      prNumber: 195,
    });

    assert.equal(readCascadeState(rootDir, {
      repo: 'laceyenterprises/adversarial-review',
      prNumber: 195,
    }), null);
    assert.equal(
      shouldBackoffReviewerSpawn(rootDir, {
        repo: 'laceyenterprises/adversarial-review',
        prNumber: 195,
        now: '2026-05-04T07:12:00.000Z',
      }).shouldBackoff,
      false
    );
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('cascade state paths validate PR numbers and encode repo slugs losslessly', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'watcher-cascade-paths-'));
  try {
    const encoded = getCascadeStatePath(rootDir, {
      repo: 'laceyenterprises/a__b',
      prNumber: 195,
    });
    const slashEncoded = getCascadeStatePath(rootDir, {
      repo: 'laceyenterprises/a/b',
      prNumber: 195,
    });

    assert.notEqual(encoded, slashEncoded);
    assert.throws(
      () => getCascadeStatePath(rootDir, { repo: 'laceyenterprises/adversarial-review', prNumber: 'NaN' }),
      /Invalid PR number/
    );
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('invalid cascade timestamps fail closed until state is cleared or rewritten', () => {
  const { rootDir, db } = setupFixture();
  try {
    const statePath = getCascadeStatePath(rootDir, {
      repo: 'laceyenterprises/adversarial-review',
      prNumber: 195,
    });
    mkdirSync(path.dirname(statePath), { recursive: true });
    writeFileSync(
      statePath,
      `${JSON.stringify({
        consecutiveCascadeFailures: 2,
        lastFailureAt: '2026-05-04T07:10:00.000Z',
        nextRetryAfter: 'not-a-date',
        backoffMinutes: 2,
      })}\n`,
      'utf8'
    );

    const gate = shouldBackoffReviewerSpawn(rootDir, {
      repo: 'laceyenterprises/adversarial-review',
      prNumber: 195,
      now: '2026-05-04T07:12:00.000Z',
    });
    assert.equal(gate.shouldBackoff, true);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('recordCascadeFailure reads legacy cascade counters and writes transient counters', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'watcher-cascade-legacy-'));
  try {
    const statePath = getCascadeStatePath(rootDir, {
      repo: 'laceyenterprises/adversarial-review',
      prNumber: 195,
    });
    mkdirSync(path.dirname(statePath), { recursive: true });
    writeFileSync(
      statePath,
      `${JSON.stringify({
        consecutiveCascadeFailures: 2,
        lastFailureAt: '2026-05-04T07:10:00.000Z',
        nextRetryAfter: '2026-05-04T07:12:00.000Z',
        backoffMinutes: 2,
      })}\n`,
      'utf8'
    );

    const state = recordCascadeFailure(rootDir, {
      repo: 'laceyenterprises/adversarial-review',
      prNumber: 195,
      failedAt: '2026-05-04T07:14:00.000Z',
      failureClass: 'reviewer-timeout',
    });

    assert.equal(state.consecutiveTransientFailures, 3);
    assert.equal(state.consecutiveCascadeFailures, undefined);
    assert.deepEqual(state.transientFailureBreakdown, { cascade: 2, 'reviewer-timeout': 1 });
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('reviewer-timeout fallback stays on the cross-model reviewer by default after threshold', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'watcher-timeout-fallback-'));
  const repo = 'laceyenterprises/agent-os';
  const prNumber = 1007;
  try {
    recordCascadeFailure(rootDir, {
      repo,
      prNumber,
      failedAt: '2026-05-27T01:20:00.000Z',
      failureClass: 'reviewer-timeout',
    });
    recordCascadeFailure(rootDir, {
      repo,
      prNumber,
      failedAt: '2026-05-27T01:40:00.000Z',
      failureClass: 'reviewer-timeout',
    });

    const selected = selectReviewerRouteForAttempt({
      rootDir,
      repoPath: repo,
      prNumber,
      subject: { builderClass: 'codex' },
      baseRoute: {
        builderClass: 'codex',
        tag: 'codex',
        reviewerModel: 'claude',
        botTokenEnv: 'GH_CLAUDE_REVIEWER_TOKEN',
      },
      env: {},
    });

    assert.equal(selected.reviewerModel, 'claude');
    assert.equal(selected.botTokenEnv, 'GH_CLAUDE_REVIEWER_TOKEN');
    assert.equal(selected.timeoutFallback, undefined);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('resolveReviewerIdentity maps the Gemini bot token env to the Gemini reviewer identity', () => {
  assert.equal(
    resolveReviewerIdentity({
      reviewerModel: 'gemini',
      botTokenEnv: 'GH_GEMINI_REVIEWER_TOKEN',
    }),
    'gemini-reviewer-lacey',
  );
  assert.equal(
    resolveReviewerIdentity({
      reviewerModel: 'claude',
      botTokenEnv: 'GH_GEMINI_REVIEWER_TOKEN',
    }),
    'gemini-reviewer-lacey',
  );
});

test('reviewer-timeout fallback refuses codex-family self-review even with explicit opt-in', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'watcher-timeout-fallback-'));
  const repo = 'laceyenterprises/agent-os';
  const prNumber = 1007;
  try {
    recordCascadeFailure(rootDir, {
      repo,
      prNumber,
      failedAt: '2026-05-27T01:20:00.000Z',
      failureClass: 'reviewer-timeout',
    });
    recordCascadeFailure(rootDir, {
      repo,
      prNumber,
      failedAt: '2026-05-27T01:40:00.000Z',
      failureClass: 'reviewer-timeout',
    });

    const selected = selectReviewerRouteForAttempt({
      rootDir,
      repoPath: repo,
      prNumber,
      subject: { builderClass: 'codex' },
      baseRoute: {
        builderClass: 'codex',
        tag: 'codex',
        reviewerModel: 'claude',
        botTokenEnv: 'GH_CLAUDE_REVIEWER_TOKEN',
      },
      env: {
        ADVERSARIAL_REVIEW_TIMEOUT_FALLBACK_MODEL: 'codex',
      },
    });

    assert.equal(selected.reviewerModel, 'claude');
    assert.equal(selected.botTokenEnv, 'GH_CLAUDE_REVIEWER_TOKEN');
    assert.equal(selected.timeoutFallback, undefined);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('reviewer-timeout fallback fails closed on unrecognized opt-in values', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'watcher-timeout-fallback-'));
  const repo = 'laceyenterprises/agent-os';
  const prNumber = 1007;
  try {
    recordCascadeFailure(rootDir, {
      repo,
      prNumber,
      failedAt: '2026-05-27T01:20:00.000Z',
      failureClass: 'reviewer-timeout',
    });
    recordCascadeFailure(rootDir, {
      repo,
      prNumber,
      failedAt: '2026-05-27T01:40:00.000Z',
      failureClass: 'reviewer-timeout',
    });

    const selected = selectReviewerRouteForAttempt({
      rootDir,
      repoPath: repo,
      prNumber,
      subject: { builderClass: 'codex' },
      baseRoute: {
        builderClass: 'codex',
        tag: 'codex',
        reviewerModel: 'claude',
        botTokenEnv: 'GH_CLAUDE_REVIEWER_TOKEN',
      },
      env: {
        ADVERSARIAL_REVIEW_TIMEOUT_FALLBACK_MODEL: 'cluade',
      },
    });

    assert.equal(selected.reviewerModel, 'claude');
    assert.equal(selected.timeoutFallback, undefined);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('pending-upstream engages after five consecutive cascades and further retries stay capped', () => {
  const { rootDir, db } = setupFixture();
  try {
    let state;
    for (let i = 0; i < CASCADE_FAILURE_CAP; i += 1) {
      state = recordCascadeFailure(rootDir, {
        repo: 'laceyenterprises/adversarial-review',
        prNumber: 195,
        failedAt: `2026-05-04T07:1${i}:00.000Z`,
      });
    }

    stmtMarkPendingUpstream(db).run(
      '2026-05-04T07:14:00.000Z',
      'Upstream cascade persisted through five retries.',
      'laceyenterprises/adversarial-review',
      195
    );

    const row = db.prepare(
      'SELECT review_status, review_attempts FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get('laceyenterprises/adversarial-review', 195);

    assert.equal(state.consecutiveTransientFailures, 5);
    assert.equal(state.backoffMinutes, 15);
    assert.equal(row.review_status, 'pending-upstream');
    assert.equal(row.review_attempts, 0);
    assert.equal(
      shouldBackoffReviewerSpawn(rootDir, {
        repo: 'laceyenterprises/adversarial-review',
        prNumber: 195,
        now: '2026-05-04T07:20:00.000Z',
      }).shouldBackoff,
      true
    );

    const capped = recordCascadeFailure(rootDir, {
      repo: 'laceyenterprises/adversarial-review',
      prNumber: 195,
      failedAt: '2026-05-04T07:30:00.000Z',
    });
    assert.equal(capped.consecutiveTransientFailures, CASCADE_FAILURE_CAP, 'pending-upstream retries stay capped');
    assert.equal(capped.backoffMinutes, 15);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('elapsed cascade nextRetryAfter allows infra retry after auto-recovery cap', () => {
  const { rootDir, db } = setupFixture();
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 195;
    for (let i = 0; i < 4; i += 1) {
      recordCascadeFailure(rootDir, {
        repo,
        prNumber,
        failedAt: `2026-05-04T07:1${i}:00.000Z`,
        failureClass: 'cascade',
        failureReason: 'routing tier (LiteLLM proxy) not ready (readiness_http_503)',
      });
    }
    db.prepare(
      `UPDATE reviewed_prs
          SET review_status = 'failed',
              failed_at = ?,
              failure_message = ?,
              reviewer_head_sha = ?,
              infra_auto_recover_attempts = ?
        WHERE repo = ? AND pr_number = ?`
    ).run(
      '2026-05-04T07:13:00.000Z',
      '[cascade] routing tier (LiteLLM proxy) not ready (readiness_http_503); infra auto-recovery cap exhausted (3/3).',
      'head-cascade',
      3,
      repo,
      prNumber,
    );

    const gate = shouldBackoffReviewerSpawn(rootDir, {
      repo,
      prNumber,
      now: '2026-05-04T07:22:00.000Z',
    });
    assert.equal(gate.shouldBackoff, false);
    assert.equal(gate.state.lastFailureReason, 'routing tier (LiteLLM proxy) not ready (readiness_http_503)');

    const stmt = prepareMarkInfraAutoRecoveryAttemptStarted(db);
    const claim = stmt.run(
      '2026-05-04T07:22:00.000Z',
      'session-cascade-retry',
      'head-cascade',
      'head-cascade',
      20 * 60 * 1000,
      '2026-05-04T07:42:00.000Z',
      repo,
      prNumber,
      '2026-05-04T07:13:00.000Z',
      'head-cascade',
      3,
      1,
      db.prepare('SELECT failure_message FROM reviewed_prs WHERE repo = ? AND pr_number = ?').get(repo, prNumber).failure_message,
    );

    assert.equal(claim.changes, 1);
    const row = db.prepare(
      'SELECT review_status, infra_auto_recover_attempts FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get(repo, prNumber);
    assert.equal(row.review_status, 'reviewing');
    assert.equal(row.infra_auto_recover_attempts, 4);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('cascade cap exhaustion alert marker persists once', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'watcher-cascade-alert-'));
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 195;
    recordCascadeFailure(rootDir, {
      repo,
      prNumber,
      failedAt: '2026-05-04T07:10:00.000Z',
      failureClass: 'cascade',
      failureReason: 'routing tier (LiteLLM proxy) not ready (readiness_http_503)',
    });

    const first = markCascadeCapExhaustedAlerted(rootDir, {
      repo,
      prNumber,
      alertedAt: '2026-05-04T07:11:00.000Z',
      failureClass: 'cascade',
      attempts: 3,
      cap: 3,
    });
    const second = markCascadeCapExhaustedAlerted(rootDir, {
      repo,
      prNumber,
      alertedAt: '2026-05-04T07:12:00.000Z',
      failureClass: 'cascade',
      attempts: 3,
      cap: 3,
    });

    assert.equal(first.marked, true);
    assert.equal(second.marked, false);
    const state = readCascadeState(rootDir, { repo, prNumber });
    assert.equal(state.capExhaustedAlertedAt, '2026-05-04T07:11:00.000Z');
    assert.equal(state.capExhaustedAlert.failureClass, 'cascade');
    assert.equal(state.capExhaustedAlert.reason, 'routing tier (LiteLLM proxy) not ready (readiness_http_503)');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('recordCascadeFailure writes atomically via temp-file rename', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'watcher-cascade-atomic-'));
  try {
    const targetPath = getCascadeStatePath(rootDir, {
      repo: 'laceyenterprises/adversarial-review',
      prNumber: 195,
    });
    const tmpPath = `${targetPath}.tmp`;
    mkdirSync(path.dirname(targetPath), { recursive: true });
    recordCascadeFailure(rootDir, {
      repo: 'laceyenterprises/adversarial-review',
      prNumber: 195,
      failedAt: '2026-05-04T07:10:00.000Z',
    });

    const state = JSON.parse(readFileSync(targetPath, 'utf8'));
    assert.equal(state.consecutiveTransientFailures, 1);
    assert.throws(() => readFileSync(tmpPath, 'utf8'), /ENOENT/);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('settleReviewerAttempt preserves pending-upstream audit fields and clears cascade state on success', () => {
  const { rootDir, db } = setupFixture();
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 195;
    const statements = {
      markPosted: prepareMarkPosted(db),
      markFailed: stmtMarkBugFailed(db),
      releaseReviewLease: db.prepare(
        "UPDATE reviewed_prs SET review_status = 'pending', failed_at = ?, failure_message = ?, review_attempts = review_attempts + 1, reviewer_lease_expires_at = NULL WHERE repo = ? AND pr_number = ? AND review_status = 'reviewing'"
      ),
      markCascadeFailed: stmtMarkCascadeFailed(db),
      markPendingUpstream: stmtMarkPendingUpstream(db),
      getReviewRow: db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?'),
    };

    for (let i = 0; i < CASCADE_FAILURE_CAP; i += 1) {
      recordCascadeFailure(rootDir, { repo, prNumber, failedAt: `2026-05-04T07:1${i}:00.000Z` });
    }
    stmtMarkPendingUpstream(db).run(
      '2026-05-04T07:14:00.000Z',
      'Upstream cascade persisted through five retries.',
      repo,
      prNumber
    );

    db.prepare(
      `UPDATE reviewed_prs
          SET review_status = 'reviewing',
              last_attempted_at = ?,
              reviewer_session_uuid = ?,
              reviewer_started_at = NULL,
              reviewer_head_sha = ?,
              reviewer_timeout_ms = ?,
              reviewer_lease_expires_at = ?,
              reviewer_pgid = NULL,
              failed_at = CASE
                WHEN review_status = 'pending-upstream' THEN failed_at
                ELSE NULL
              END,
              failure_message = CASE
                WHEN review_status = 'pending-upstream' THEN failure_message
                ELSE NULL
              END
        WHERE repo = ?
          AND pr_number = ?
          AND review_status IN ('pending', 'pending-upstream')`
    ).run(
      '2026-05-04T07:30:00.000Z',
      'session-cascade',
      'head-cascade',
      20 * 60 * 1000,
      '2026-05-04T07:50:00.000Z',
      repo,
      prNumber
    );

    let row = db.prepare(
      'SELECT review_status, failed_at, failure_message FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get(repo, prNumber);
    assert.equal(row.failed_at, '2026-05-04T07:14:00.000Z');
    assert.equal(row.failure_message, 'Upstream cascade persisted through five retries.');

    settleReviewerAttempt({
      rootDir,
      repoPath: repo,
      prNumber,
      reviewerSessionUuid: 'session-cascade',
      reviewerHeadSha: 'head-cascade',
      result: { ok: true },
      statements,
      log: { warn() {} },
    });

    row = db.prepare(
      'SELECT review_status, review_attempts, failure_message FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get(repo, prNumber);
    assert.equal(row.review_status, 'posted');
    assert.equal(row.review_attempts, 1);
    assert.equal(row.failure_message, null);
    assert.equal(readCascadeState(rootDir, { repo, prNumber }), null);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('settleReviewerAttempt marks success posted before optional cycle-cap bookkeeping', () => {
  const { rootDir, db } = setupFixture();
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 195;
    let markPostedCalls = 0;
    let getReviewRowCalls = 0;
    const markPostedStmt = prepareMarkPosted(db);
    db.prepare(
      "UPDATE reviewed_prs SET review_status = 'reviewing', reviewer_head_sha = ? WHERE repo = ? AND pr_number = ?"
    ).run('head-success', repo, prNumber);

    settleReviewerAttempt({
      rootDir,
      repoPath: repo,
      prNumber,
      reviewerHeadSha: 'head-success',
      result: { ok: true },
      statements: {
        markPosted: {
          run(...args) {
            markPostedCalls += 1;
            return markPostedStmt.run(...args);
          },
        },
        markFailed: stmtMarkBugFailed(db),
        releaseReviewLease: db.prepare(
          "UPDATE reviewed_prs SET review_status = 'pending', failed_at = ?, failure_message = ?, review_attempts = review_attempts + 1, reviewer_lease_expires_at = NULL WHERE repo = ? AND pr_number = ? AND review_status = 'reviewing'"
        ),
        markCascadeFailed: stmtMarkCascadeFailed(db),
        markPendingUpstream: stmtMarkPendingUpstream(db),
        getReviewRow: {
          get() {
            getReviewRowCalls += 1;
            if (getReviewRowCalls === 1) {
              const err = new Error('database is locked');
              err.code = 'SQLITE_BUSY';
              throw err;
            }
            return { reviewer_head_sha: 'head-success' };
          },
        },
      },
      log: { warn() {}, log() {} },
    });

    const row = db.prepare(
      'SELECT review_status, review_attempts, failure_message FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get(repo, prNumber);
    assert.equal(row.review_status, 'posted');
    assert.equal(row.review_attempts, 1);
    assert.equal(row.failure_message, null);
    assert.equal(markPostedCalls, 1);
    assert.equal(getReviewRowCalls, 2);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('settleReviewerAttempt does not retry markPosted when heartbeat hits SQLITE_BUSY', () => {
  const { rootDir, db } = setupFixture();
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 195;
    let markPostedCalls = 0;
    let heartbeatCalls = 0;
    const markPostedStmt = prepareMarkPosted(db);
    db.prepare(
      "UPDATE reviewed_prs SET review_status = 'reviewing', reviewer_head_sha = ? WHERE repo = ? AND pr_number = ?"
    ).run('head-heartbeat', repo, prNumber);

    settleReviewerAttempt({
      rootDir,
      repoPath: repo,
      prNumber,
      reviewerHeadSha: 'head-heartbeat',
      result: { ok: true },
      statements: {
        markPosted: {
          run(...args) {
            markPostedCalls += 1;
            return markPostedStmt.run(...args);
          },
        },
        markFailed: stmtMarkBugFailed(db),
        releaseReviewLease: db.prepare(
          "UPDATE reviewed_prs SET review_status = 'pending', failed_at = ?, failure_message = ?, review_attempts = review_attempts + 1, reviewer_lease_expires_at = NULL WHERE repo = ? AND pr_number = ? AND review_status = 'reviewing'"
        ),
        markCascadeFailed: stmtMarkCascadeFailed(db),
        markPendingUpstream: stmtMarkPendingUpstream(db),
        getReviewRow: {
          get() {
            return { reviewer_head_sha: 'head-heartbeat' };
          },
        },
      },
      markReviewHeartbeat() {
        heartbeatCalls += 1;
        if (heartbeatCalls === 1) {
          const err = new Error('database is locked');
          err.code = 'SQLITE_BUSY';
          throw err;
        }
      },
      log: { warn() {}, log() {} },
    });

    const row = db.prepare(
      'SELECT review_status, review_attempts, failure_message FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get(repo, prNumber);
    assert.equal(row.review_status, 'posted');
    assert.equal(row.review_attempts, 1);
    assert.equal(row.failure_message, null);
    assert.equal(markPostedCalls, 1);
    assert.equal(heartbeatCalls, 2);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('recordSuccessfulReviewCycleVerdict skips settled reviews with no standing blockers', () => {
  const { rootDir, db } = setupFixture();
  try {
    const result = recordSuccessfulReviewCycleVerdict({
      db,
      repoPath: 'laceyenterprises/adversarial-review',
      prNumber: 195,
      headSha: 'clean-head',
      postedAt: '2026-06-04T01:00:00.000Z',
      result: {
        ok: true,
        reviewBody: [
          '## Summary',
          'Clean verdict.',
          '',
          '## Blocking issues',
          '- None.',
          '',
          '## Verdict',
          'Comment only',
        ].join('\n'),
      },
      windowHours: 24,
      logger: { warn() {}, log() {} },
    });

    assert.equal(result.recorded, false);
    assert.equal(result.reason, 'no-standing-blocking-findings');
    const count = db.prepare('SELECT COUNT(*) AS n FROM review_cycle_verdicts').get().n;
    assert.equal(count, 0);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('recordSuccessfulReviewCycleVerdict counts reviews with standing blockers', () => {
  const { rootDir, db } = setupFixture();
  try {
    const result = recordSuccessfulReviewCycleVerdict({
      db,
      repoPath: 'laceyenterprises/adversarial-review',
      prNumber: 195,
      headSha: 'blocking-head',
      postedAt: '2026-06-04T01:00:00.000Z',
      result: {
        ok: true,
        reviewBody: [
          '## Summary',
          'Blocking verdict.',
          '',
          '## Blocking issues',
          '- **Persisted blocker**',
          '  - **File:** src/watcher.mjs',
          '  - **Lines:** 1-2',
          '  - **Problem:** The watcher is still unsafe.',
          '',
          '## Verdict',
          'Request changes',
        ].join('\n'),
      },
      windowHours: 24,
      logger: { warn() {}, log() {} },
    });

    assert.equal(result.recorded, true);
    assert.equal(result.count, 1);
    const count = db.prepare('SELECT COUNT(*) AS n FROM review_cycle_verdicts').get().n;
    assert.equal(count, 1);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('settleReviewerAttempt records cascade failures and leaves terminal evidence after infra cap', () => {
  const { rootDir, db } = setupFixture();
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 195;
    const warnings = [];
    const statements = {
      markPosted: prepareMarkPosted(db),
      markFailed: stmtMarkBugFailed(db),
      releaseReviewLease: db.prepare(
        "UPDATE reviewed_prs SET review_status = 'pending', failed_at = ?, failure_message = ?, review_attempts = review_attempts + 1, reviewer_lease_expires_at = NULL WHERE repo = ? AND pr_number = ? AND review_status = 'reviewing'"
      ),
      markCascadeFailed: stmtMarkCascadeFailed(db),
      markPendingUpstream: stmtMarkPendingUpstream(db),
      getReviewRow: db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?'),
    };

    for (let i = 0; i < 4; i += 1) {
      db.prepare("UPDATE reviewed_prs SET review_status = 'reviewing' WHERE repo = ? AND pr_number = ?").run(repo, prNumber);
      settleReviewerAttempt({
        rootDir,
        repoPath: repo,
        prNumber,
        result: {
          ok: false,
          error: 'All upstream attempts failed in LiteLLM reviewer lane.',
          failureClass: 'cascade',
        },
        failureAt: `2026-05-04T07:1${i}:00.000Z`,
        maxRemediationRounds: 1,
        statements,
        log: { warn: (line) => warnings.push(line) },
      });
    }

    const row = db.prepare(
      'SELECT review_status, review_attempts, failure_message, infra_auto_recover_attempts FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get(repo, prNumber);
    const state = readCascadeState(rootDir, { repo, prNumber });

    assert.equal(row.review_status, 'failed');
    assert.equal(row.review_attempts, 0);
    assert.equal(row.infra_auto_recover_attempts, 3);
    assert.match(row.failure_message, /^\[cascade\]/);
    assert.match(row.failure_message, /All upstream attempts failed/);
    assert.match(row.failure_message, /infra auto-recovery cap exhausted/);
    assert.equal(state.consecutiveTransientFailures, 4);
    assert.equal(state.backoffMinutes, 8);
    assert.match(warnings.join('\n'), /exhausted infra auto-recovery cap/);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('settleReviewerAttempt keeps contextual defaults for empty transient errors', () => {
  const { rootDir, db } = setupFixture();
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 195;
    const statements = {
      markPosted: prepareMarkPosted(db),
      markFailed: stmtMarkBugFailed(db),
      releaseReviewLease: db.prepare(
        "UPDATE reviewed_prs SET review_status = 'pending', failed_at = ?, failure_message = ?, review_attempts = review_attempts + 1, reviewer_lease_expires_at = NULL WHERE repo = ? AND pr_number = ? AND review_status = 'reviewing'"
      ),
      markCascadeFailed: stmtMarkCascadeFailed(db),
      markPendingUpstream: stmtMarkPendingUpstream(db),
      getReviewRow: db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?'),
    };

    settleReviewerAttempt({
      rootDir,
      repoPath: repo,
      prNumber,
      result: {
        ok: false,
        error: '',
        failureClass: 'cascade',
      },
      failureAt: '2026-05-04T07:10:00.000Z',
      maxRemediationRounds: 1,
      statements,
      log: { warn() {} },
    });

    const row = db.prepare(
      'SELECT review_status, review_attempts, failure_message FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get(repo, prNumber);

    assert.equal(row.review_status, 'pending-upstream');
    assert.equal(row.review_attempts, 0);
    assert.equal(
      row.failure_message,
      '[cascade] Reviewer hit a LiteLLM/upstream cascade failure; watcher backoff engaged.'
    );
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('settleReviewerAttempt records reviewer timeout class without burning attempts', () => {
  const { rootDir, db } = setupFixture();
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 195;
    const warnings = [];
    const statements = {
      markPosted: prepareMarkPosted(db),
      markFailed: stmtMarkBugFailed(db),
      releaseReviewLease: db.prepare(
        "UPDATE reviewed_prs SET review_status = 'pending', failed_at = ?, failure_message = ?, review_attempts = review_attempts + 1, reviewer_lease_expires_at = NULL WHERE repo = ? AND pr_number = ? AND review_status = 'reviewing'"
      ),
      markCascadeFailed: stmtMarkCascadeFailed(db),
      markPendingUpstream: stmtMarkPendingUpstream(db),
      getReviewRow: db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?'),
    };

    settleReviewerAttempt({
      rootDir,
      repoPath: repo,
      prNumber,
      result: {
        ok: false,
        error: 'Command failed after reviewer timeout',
        failureClass: 'reviewer-timeout',
      },
      failureAt: '2026-05-04T07:10:00.000Z',
      maxRemediationRounds: 1,
      statements,
      log: { warn: (line) => warnings.push(line) },
    });

    const row = db.prepare(
      'SELECT review_status, review_attempts, failure_message FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get(repo, prNumber);

    assert.equal(row.review_status, 'pending-upstream');
    assert.equal(row.review_attempts, 0);
    assert.match(row.failure_message, /^\[reviewer-timeout\]/);
    assert.match(warnings.join('\n'), /Reviewer reviewer-timeout failure/);
    assert.equal(readCascadeState(rootDir, { repo, prNumber }).consecutiveTransientFailures, 1);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('settleReviewerAttempt records launchctl bootstrap stderr without burning attempts', () => {
  const { rootDir, db } = setupFixture();
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 195;
    const statements = {
      markPosted: prepareMarkPosted(db),
      markFailed: stmtMarkBugFailed(db),
      releaseReviewLease: db.prepare(
        "UPDATE reviewed_prs SET review_status = 'pending', failed_at = ?, failure_message = ?, review_attempts = review_attempts + 1, reviewer_lease_expires_at = NULL WHERE repo = ? AND pr_number = ? AND review_status = 'reviewing'"
      ),
      markCascadeFailed: stmtMarkCascadeFailed(db),
      markPendingUpstream: stmtMarkPendingUpstream(db),
      getReviewRow: db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?'),
    };

    settleReviewerAttempt({
      rootDir,
      repoPath: repo,
      prNumber,
      result: {
        ok: false,
        error: 'Claude launchctl session bootstrap failed: Command failed with code 1',
        failureClass: 'launchctl-bootstrap',
        stderr: 'bootstrap failed: 5: Input/output error',
        exitCode: 1,
      },
      failureAt: '2026-09-10T07:10:00.000Z',
      maxRemediationRounds: 1,
      statements,
      log: { warn() {} },
    });

    const row = db.prepare(
      'SELECT review_status, review_attempts, failure_message FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get(repo, prNumber);

    assert.equal(row.review_status, 'pending-upstream');
    assert.equal(row.review_attempts, 0);
    assert.match(row.failure_message, /^\[launchctl-bootstrap\]/);
    assert.match(row.failure_message, /Command failed with code 1/);
    assert.match(row.failure_message, /stderr tail:\nbootstrap failed: 5: Input\/output error/);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('settleReviewerAttempt records oauth-broken without burning review attempts but charges infra recovery', () => {
  const { rootDir, db } = setupFixture();
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 195;
    const warnings = [];
    const statements = {
      markPosted: prepareMarkPosted(db),
      markFailed: stmtMarkBugFailed(db),
      releaseReviewLease: db.prepare(
        "UPDATE reviewed_prs SET review_status = 'pending', failed_at = ?, failure_message = ?, review_attempts = review_attempts + 1, reviewer_lease_expires_at = NULL WHERE repo = ? AND pr_number = ? AND review_status = 'reviewing'"
      ),
      markCascadeFailed: stmtMarkCascadeFailed(db),
      markPendingUpstream: stmtMarkPendingUpstream(db),
      markReviewerCredentialOutage: prepareMarkReviewerCredentialOutage(db),
      getReviewRow: db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?'),
    };

    settleReviewerAttempt({
      rootDir,
      repoPath: repo,
      prNumber,
      result: {
        ok: false,
        error: 'Claude auth probe failed: Command timed out after 60000ms',
        failureClass: 'oauth-broken',
      },
      failureAt: '2026-08-02T01:20:39.508Z',
      maxRemediationRounds: 2,
      statements,
      log: { warn: (line) => warnings.push(line) },
    });

    const row = db.prepare(
      'SELECT review_status, review_attempts, failure_message, infra_auto_recover_attempts FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get(repo, prNumber);
    const state = readCascadeState(rootDir, { repo, prNumber });

    assert.equal(row.review_status, 'pending-upstream');
    assert.equal(row.review_attempts, 0);
    assert.equal(row.infra_auto_recover_attempts, 1);
    assert.match(row.failure_message, /^\[oauth-broken\]/);
    assert.equal(state.lastFailureClass, 'oauth-broken');
    assert.deepEqual(state.transientFailureBreakdown, { 'oauth-broken': 1 });
    assert.match(warnings.join('\n'), /Reviewer oauth-broken failure/);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('settleReviewerAttempt holds token-refresh-pending without burning attempts or requesting re-authentication', () => {
  const { rootDir, db } = setupFixture();
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 195;
    const warnings = [];
    db.prepare("UPDATE reviewed_prs SET review_status = 'reviewing' WHERE repo = ? AND pr_number = ?").run(repo, prNumber);
    const statements = {
      markPosted: prepareMarkPosted(db),
      markFailed: stmtMarkBugFailed(db),
      releaseReviewLease: db.prepare(
        "UPDATE reviewed_prs SET review_status = 'pending', failed_at = ?, failure_message = ?, review_attempts = review_attempts + 1, reviewer_lease_expires_at = NULL WHERE repo = ? AND pr_number = ? AND review_status = 'reviewing'"
      ),
      markCascadeFailed: stmtMarkCascadeFailed(db),
      markPendingUpstream: stmtMarkPendingUpstream(db),
      markTokenRefreshHold: prepareMarkTokenRefreshHold(db),
      getReviewRow: db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?'),
    };

    settleReviewerAttempt({
      rootDir,
      repoPath: repo,
      prNumber,
      result: {
        ok: false,
        error: 'broker Claude reviewer token expires too soon for subprocess handoff',
        failureClass: 'token-refresh-pending',
      },
      failureAt: '2026-09-26T08:00:00.000Z',
      maxRemediationRounds: 2,
      statements,
      log: { warn: (line) => warnings.push(line) },
    });

    const row = db.prepare(
      'SELECT review_status, review_attempts, failure_message, infra_auto_recover_attempts FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get(repo, prNumber);
    const state = readCascadeState(rootDir, { repo, prNumber });

    assert.equal(row.review_status, 'pending-upstream');
    assert.equal(row.review_attempts, 0);
    assert.equal(row.infra_auto_recover_attempts, 0);
    assert.match(row.failure_message, /^\[token-refresh-pending\]/);
    assert.equal(state.backoffMinutes, 1);
    assert.equal(state.lastFailureClass, 'token-refresh-pending');
    assert.equal(state.tokenRefreshHold.refusals, 1);
    assert.doesNotMatch(warnings.join('\n'), /re-authenticate|credentials unavailable/i);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('single-PR oauth-broken failures exhaust infra recovery cap', () => {
  const { rootDir, db } = setupFixture();
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 195;
    const statements = {
      markPosted: prepareMarkPosted(db),
      markFailed: stmtMarkBugFailed(db),
      releaseReviewLease: db.prepare(
        "UPDATE reviewed_prs SET review_status = 'pending', failed_at = ?, failure_message = ?, review_attempts = review_attempts + 1, reviewer_lease_expires_at = NULL WHERE repo = ? AND pr_number = ? AND review_status = 'reviewing'"
      ),
      markCascadeFailed: stmtMarkCascadeFailed(db),
      markPendingUpstream: stmtMarkPendingUpstream(db),
      markReviewerCredentialOutage: prepareMarkReviewerCredentialOutage(db),
      getReviewRow: db.prepare(
        'SELECT review_status, review_attempts, failed_at, failure_message, infra_auto_recover_attempts FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
      ),
    };

    for (let attempt = 0; attempt < 3; attempt += 1) {
      db.prepare("UPDATE reviewed_prs SET review_status = 'reviewing' WHERE repo = ? AND pr_number = ?")
        .run(repo, prNumber);
      settleReviewerAttempt({
        rootDir,
        repoPath: repo,
        prNumber,
        reviewerModel: 'claude',
        result: {
          ok: false,
          error: 'credential mint rejected this PR',
          failureClass: 'oauth-broken',
        },
        failureAt: `2026-08-02T01:2${attempt}:39.508Z`,
        maxRemediationRounds: 2,
        statements,
        log: { warn() {} },
      });

      const row = statements.getReviewRow.get(repo, prNumber);
      assert.equal(row.review_status, 'pending-upstream');
      assert.equal(row.review_attempts, 0);
      assert.equal(row.infra_auto_recover_attempts, attempt + 1);
    }

    db.prepare("UPDATE reviewed_prs SET review_status = 'reviewing' WHERE repo = ? AND pr_number = ?")
      .run(repo, prNumber);
    settleReviewerAttempt({
      rootDir,
      repoPath: repo,
      prNumber,
      reviewerModel: 'claude',
      result: {
        ok: false,
        error: 'credential mint rejected this PR',
        failureClass: 'oauth-broken',
      },
      failureAt: '2026-08-02T01:23:39.508Z',
      maxRemediationRounds: 2,
      statements,
      log: { warn() {} },
    });

    const terminal = statements.getReviewRow.get(repo, prNumber);
    assert.equal(terminal.review_status, 'failed');
    assert.equal(terminal.review_attempts, 0);
    assert.equal(terminal.infra_auto_recover_attempts, 3);
    assert.match(terminal.failure_message, /^\[oauth-broken\]/);
    assert.match(terminal.failure_message, /infra auto-recovery cap exhausted/);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('oauth-broken across distinct PRs opens a model outage and success re-arms parked PRs', () => {
  const repo = 'example/review-fixture';
  const { rootDir, db } = setupFixture();
  try {
    db.prepare(
      'UPDATE reviewed_prs SET repo = ?, reviewer = ?, review_status = ?, infra_auto_recover_attempts = ? WHERE pr_number = ?'
    ).run(repo, 'claude', 'reviewing', 2, 195);
    db.prepare(
      'INSERT INTO reviewed_prs (repo, pr_number, reviewed_at, reviewer, pr_state, review_status, review_attempts, infra_auto_recover_attempts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(repo, 196, '2026-09-25T18:00:00.000Z', 'claude', 'open', 'reviewing', 0, 0);
    db.prepare(
      `INSERT INTO reviewed_prs (
         repo, pr_number, reviewed_at, reviewer, pr_state, review_status,
         review_attempts, infra_auto_recover_attempts, failure_message,
         reviewer_session_uuid, reviewer_lease_expires_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      repo,
      197,
      '2026-09-25T18:00:00.000Z',
      'claude',
      'open',
      'reviewing',
      0,
      1,
      '[oauth-broken] prior credential evidence kept during claim',
      'live-session-197',
      '2026-09-25T18:30:00.000Z'
    );
    db.prepare(
      'INSERT INTO reviewed_prs (repo, pr_number, reviewed_at, reviewer, pr_state, review_status, review_attempts, infra_auto_recover_attempts, failure_message) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      repo,
      198,
      '2026-09-25T18:00:00.000Z',
      'claude',
      'open',
      'failed',
      0,
      3,
      '[oauth-broken] credential mint returned 503\nSystem: infra auto-recovery cap exhausted (3/3).'
    );

    const statements = {
      markPosted: prepareMarkPosted(db),
      markFailed: stmtMarkBugFailed(db),
      releaseReviewLease: db.prepare(
        "UPDATE reviewed_prs SET review_status = 'pending', failed_at = ?, failure_message = ?, review_attempts = review_attempts + 1 WHERE repo = ? AND pr_number = ?"
      ),
      markCascadeFailed: stmtMarkCascadeFailed(db),
      markPendingUpstream: stmtMarkPendingUpstream(db),
      markReviewerCredentialOutage: prepareMarkReviewerCredentialOutage(db),
      promoteReviewerCredentialOutage: preparePromoteReviewerCredentialOutage(db),
      rearmReviewerCredentialOutage: prepareRearmReviewerCredentialOutage(db),
      getReviewRow: db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?'),
    };
    const fail = (prNumber, failureAt) => settleReviewerAttempt({
      rootDir,
      repoPath: repo,
      prNumber,
      reviewerModel: 'claude',
      result: { ok: false, failureClass: 'oauth-broken', error: 'credential mint returned 503' },
      failureAt,
      maxRemediationRounds: 2,
      statements,
      log: { warn() {} },
    });

    fail(195, '2026-09-25T18:01:00.000Z');
    assert.equal(shouldPauseReviewerModel(rootDir, 'claude').paused, false);
    fail(196, '2026-09-25T18:05:00.000Z');

    const outage = readReviewerCredentialOutage(rootDir, 'claude');
    assert.equal(outage.active, true);
    assert.equal(outage.reason, 'reviewer-credential:claude');
    assert.equal(outage.distinctPrCount, 2);
    assert.equal(outage.nextProbeAt, '2026-09-25T18:10:00.000Z');
    assert.equal(shouldPauseReviewerModel(rootDir, 'claude', {
      now: '2026-09-25T18:09:59.000Z',
    }).paused, true);
    assert.equal(shouldPauseReviewerModel(rootDir, 'claude', {
      now: '2026-09-25T18:10:00.000Z', reserve: false,
    }).probeDue, true);
    assert.equal(readReviewerCredentialOutage(rootDir, 'claude').lastProbeAt, undefined);
    assert.equal(shouldPauseReviewerModel(rootDir, 'claude', {
      now: '2026-09-25T18:10:00.000Z',
    }).probe, true);
    assert.equal(shouldPauseReviewerModel(rootDir, 'claude', {
      now: '2026-09-25T18:10:01.000Z',
    }).paused, true, 'only one PR can probe during the interval');
    recordReviewerCredentialFailure(rootDir, {
      reviewerModel: 'claude', repo, prNumber: 196,
      failedAt: '2026-09-25T18:10:10.000Z',
    });
    assert.equal(readReviewerCredentialOutage(rootDir, 'claude').nextProbeAt,
      '2026-09-25T18:15:00.000Z', 'a failed probe must retain the next recovery window');
    assert.equal(shouldPauseReviewerModel(rootDir, 'claude', {
      now: '2026-09-25T18:15:00.000Z',
    }).probe, true, 'a later retry can discover recovered credentials');
    const parked = db.prepare(
      'SELECT pr_number, review_status, infra_auto_recover_attempts, failure_message, reviewer_session_uuid, reviewer_lease_expires_at FROM reviewed_prs ORDER BY pr_number'
    ).all();
    assert.deepEqual(parked.map((row) => [row.pr_number, row.review_status, row.infra_auto_recover_attempts]), [
      [195, 'pending-upstream', 3],
      [196, 'pending-upstream', 0],
      [197, 'reviewing', 1],
      [198, 'failed', 3],
    ]);
    assert.ok(parked.filter((row) => row.pr_number === 195 || row.pr_number === 196)
      .every((row) => row.failure_message.startsWith('[outage-transient:reviewer-credential:claude]')));
    assert.equal(parked.find((row) => row.pr_number === 197).reviewer_session_uuid, 'live-session-197');
    assert.equal(parked.find((row) => row.pr_number === 197).reviewer_lease_expires_at, '2026-09-25T18:30:00.000Z');
    assert.match(parked.find((row) => row.pr_number === 198).failure_message, /infra auto-recovery cap exhausted/);

    db.prepare('UPDATE reviewed_prs SET reviewer = ? WHERE repo = ? AND pr_number = ?')
      .run('codex', repo, 195);

    const settle = (result) => {
      db.prepare(`UPDATE reviewed_prs SET review_status = 'reviewing', reviewer_head_sha = ?
        WHERE repo = ? AND pr_number = 196`).run('synthetic-head', repo);
      settleReviewerAttempt({
        rootDir, repoPath: repo, prNumber: 196, reviewerModel: 'claude',
        reviewerHeadSha: 'synthetic-head', result: { ok: true, ...result },
        statements, log: { warn() {} },
      });
    };
    const freshPost = Date.parse('2026-09-25T18:15:01.000Z');
    settle({ durablePostedAt: freshPost, pipeline: {} });
    assert.equal(readReviewerCredentialOutage(rootDir, 'claude').lastUnverifiedSuccessAt, new Date(freshPost).toISOString());
    for (const result of [
      {},
      { verifiedReviewerPostedAt: Date.parse('2026-09-25T18:10:10.000Z') },
      { verifiedReviewerPostedAt: freshPost, effectiveReviewerModel: 'codex' },
      { verifiedReviewerPostedAt: freshPost, tokenUsage: { source: 'preserved-review-redelivery' } },
    ]) {
      settle(result);
      assert.equal(readReviewerCredentialOutage(rootDir, 'claude').active, true, JSON.stringify(result));
      assert.equal(db.prepare('SELECT review_status FROM reviewed_prs WHERE pr_number = 195').get().review_status, 'pending-upstream');
    }
    const rearm = statements.rearmReviewerCredentialOutage;
    statements.rearmReviewerCredentialOutage = { run() { throw new Error('synthetic write failure'); } };
    settle({ verifiedReviewerPostedAt: freshPost });
    assert.equal(readReviewerCredentialOutage(rootDir, 'claude').active, true);
    assert.equal(db.prepare('SELECT review_status FROM reviewed_prs WHERE pr_number = 195').get().review_status, 'pending-upstream');
    statements.rearmReviewerCredentialOutage = rearm;
    settle({ verifiedReviewerPostedAt: freshPost });
    assert.equal(readReviewerCredentialOutage(rootDir, 'claude'), null);
    assert.equal(shouldPauseReviewerModel(rootDir, 'claude').paused, false);
    assert.equal(db.prepare('SELECT review_status FROM reviewed_prs WHERE pr_number = 195').get().review_status, 'pending');
    assert.equal(db.prepare('SELECT review_status FROM reviewed_prs WHERE pr_number = 196').get().review_status, 'posted');
    assert.deepEqual(
      db.prepare('SELECT review_status, failure_message, reviewer_session_uuid FROM reviewed_prs WHERE pr_number = 197').get(),
      {
        review_status: 'reviewing',
        failure_message: '[oauth-broken] prior credential evidence kept during claim',
        reviewer_session_uuid: 'live-session-197',
      }
    );
    assert.deepEqual(
      db.prepare('SELECT review_status, infra_auto_recover_attempts, failure_message FROM reviewed_prs WHERE pr_number = 198').get(),
      {
        review_status: 'failed',
        infra_auto_recover_attempts: 3,
        failure_message: '[oauth-broken] credential mint returned 503\nSystem: infra auto-recovery cap exhausted (3/3).',
      }
    );
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('active reviewer credential outage allows a periodic recovery probe', () => {
  const { rootDir, db } = setupFixture();
  try {
    const repo = 'laceyenterprises/adversarial-review';

    recordReviewerCredentialFailure(rootDir, {
      reviewerModel: 'claude',
      repo,
      prNumber: 195,
      failedAt: '2026-09-25T18:01:00.000Z',
    });
    recordReviewerCredentialFailure(rootDir, {
      reviewerModel: 'claude',
      repo,
      prNumber: 196,
      failedAt: '2026-09-25T18:05:00.000Z',
    });

    const held = shouldPauseReviewerModel(rootDir, 'claude', {
      now: '2026-09-25T18:09:59.999Z',
    });
    assert.equal(held.paused, true);
    assert.equal(held.nextProbeAfter, '2026-09-25T18:10:00.000Z');

    const due = shouldPauseReviewerModel(rootDir, 'claude', {
      now: '2026-09-25T18:10:00.000Z',
    });
    assert.equal(due.paused, false);
    assert.equal(due.probe, true);
    assert.equal(due.nextProbeAfter, '2026-09-25T18:10:00.000Z');

    assert.equal(releaseReviewerCredentialProbe(rootDir, 'claude', due), true);
    assert.equal(readReviewerCredentialOutage(rootDir, 'claude').nextProbeAt,
      '2026-09-25T18:10:00.000Z');
    assert.equal(shouldPauseReviewerModel(rootDir, 'claude', {
      now: '2026-09-25T18:10:00.000Z', reserve: false,
    }).probeDue, true);
    const renewed = shouldPauseReviewerModel(rootDir, 'claude', {
      now: '2026-09-25T18:10:00.000Z',
    });
    assert.equal(renewed.probe, true);

    const reservedProbeHold = shouldPauseReviewerModel(rootDir, 'claude', {
      now: '2026-09-25T18:10:00.001Z',
    });
    assert.equal(reservedProbeHold.paused, true);
    assert.equal(reservedProbeHold.nextProbeAfter, '2026-09-25T18:15:00.000Z');

    recordReviewerCredentialFailure(rootDir, {
      reviewerModel: 'claude',
      repo,
      prNumber: 197,
      failedAt: '2026-09-25T18:10:01.000Z',
    });
    const refreshedHold = shouldPauseReviewerModel(rootDir, 'claude', {
      now: '2026-09-25T18:10:02.000Z',
    });
    assert.equal(refreshedHold.paused, true);
    assert.equal(refreshedHold.nextProbeAfter, '2026-09-25T18:15:00.000Z');
    assert.equal(readReviewerCredentialOutage(rootDir, 'claude').active, true);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('two persistently failing PRs exhaust the model probe window and per-PR recovery cap', () => {
  const { rootDir, db } = setupFixture();
  try {
    const repo = 'laceyenterprises/adversarial-review';
    db.prepare("UPDATE reviewed_prs SET review_status = 'reviewing' WHERE pr_number = 195").run();
    db.prepare(`INSERT INTO reviewed_prs
      (repo, pr_number, reviewed_at, reviewer, pr_state, review_status, review_attempts, infra_auto_recover_attempts)
      VALUES (?, 196, '2026-09-25T18:00:00.000Z', 'claude', 'open', 'reviewing', 0, 0)`).run(repo);
    const statements = {
      markCascadeFailed: stmtMarkCascadeFailed(db),
      markPendingUpstream: stmtMarkPendingUpstream(db),
      markReviewerCredentialOutage: prepareMarkReviewerCredentialOutage(db),
      promoteReviewerCredentialOutage: preparePromoteReviewerCredentialOutage(db),
      getReviewRow: db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?'),
    };
    const fail = (prNumber, minute) => {
      db.prepare("UPDATE reviewed_prs SET review_status = 'reviewing' WHERE pr_number = ?").run(prNumber);
      settleReviewerAttempt({
        rootDir, repoPath: repo, prNumber, reviewerModel: 'claude',
        result: { ok: false, failureClass: 'oauth-broken', error: 'persistent credential rejection' },
        failureAt: `2026-09-25T18:${String(minute).padStart(2, '0')}:01.000Z`,
        maxRemediationRounds: 2, statements, log: { warn() {} },
      });
    };
    fail(195, 1);
    fail(196, 2);
    for (const [prNumber, minute] of [[195, 7], [196, 12], [195, 17]]) {
      assert.equal(shouldPauseReviewerModel(rootDir, 'claude', {
        now: `2026-09-25T18:${String(minute).padStart(2, '0')}:01.000Z`,
      }).probe, true);
      fail(prNumber, minute);
    }
    const outage = readReviewerCredentialOutage(rootDir, 'claude');
    assert.equal(outage.active, false);
    assert.equal(outage.exhausted, true);
    assert.equal(outage.probeFailures, 3);
    assert.equal(shouldPauseReviewerModel(rootDir, 'claude').paused, false);
    for (const [prNumber, minute] of [[195, 18], [195, 19], [195, 20], [196, 21], [196, 22], [196, 23], [196, 24]]) {
      fail(prNumber, minute);
    }
    const rows = db.prepare('SELECT pr_number, review_status, failure_message FROM reviewed_prs WHERE pr_number IN (195, 196) ORDER BY pr_number').all();
    assert.deepEqual(rows.map((row) => row.review_status), ['failed', 'failed']);
    assert.ok(rows.every((row) => row.failure_message.includes('infra auto-recovery cap exhausted')));
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('credential outage file write failure still settles the reviewer row', () => {
  const { rootDir, db } = setupFixture();
  try {
    const statePath = path.join(rootDir, 'data', 'reviewer-credential-outages', 'claude.json');
    mkdirSync(statePath, { recursive: true });
    db.prepare("UPDATE reviewed_prs SET review_status = 'reviewing' WHERE pr_number = 195").run();
    const warnings = [];
    settleReviewerAttempt({
      rootDir, repoPath: 'laceyenterprises/adversarial-review', prNumber: 195,
      reviewerModel: 'claude',
      result: { ok: false, failureClass: 'oauth-broken', error: 'credential rejected' },
      failureAt: '2026-09-25T18:01:00.000Z', maxRemediationRounds: 2,
      statements: {
        markCascadeFailed: stmtMarkCascadeFailed(db),
        markPendingUpstream: stmtMarkPendingUpstream(db),
        getReviewRow: db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?'),
      },
      log: { warn: (message) => warnings.push(message) },
    });
    const row = db.prepare('SELECT review_status, infra_auto_recover_attempts FROM reviewed_prs WHERE pr_number = 195').get();
    assert.deepEqual(row, { review_status: 'pending-upstream', infra_auto_recover_attempts: 1 });
    assert.match(warnings.join('\n'), /Credential outage write failed/);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('settleReviewerAttempt records provider overload without burning attempts', () => {
  const { rootDir, db } = setupFixture();
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 195;
    const warnings = [];
    const statements = {
      markPosted: prepareMarkPosted(db),
      markFailed: stmtMarkBugFailed(db),
      releaseReviewLease: db.prepare(
        "UPDATE reviewed_prs SET review_status = 'pending', failed_at = ?, failure_message = ?, review_attempts = review_attempts + 1, reviewer_lease_expires_at = NULL WHERE repo = ? AND pr_number = ? AND review_status = 'reviewing'"
      ),
      markCascadeFailed: stmtMarkCascadeFailed(db),
      markPendingUpstream: stmtMarkPendingUpstream(db),
      getReviewRow: db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?'),
    };

    settleReviewerAttempt({
      rootDir,
      repoPath: repo,
      prNumber,
      result: {
        ok: false,
        error: 'API Error 529: provider overloaded',
        failureClass: PROVIDER_OVERLOADED_FAILURE_CLASS,
      },
      failureAt: '2026-05-04T07:10:00.000Z',
      maxRemediationRounds: 1,
      statements,
      log: { warn: (line) => warnings.push(line) },
    });

    const row = db.prepare(
      'SELECT review_status, review_attempts, failure_message FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get(repo, prNumber);
    const state = readCascadeState(rootDir, { repo, prNumber });

    assert.equal(row.review_status, 'pending-upstream');
    assert.equal(row.review_attempts, 0);
    assert.match(row.failure_message, new RegExp(`^\\[${PROVIDER_OVERLOADED_FAILURE_CLASS}\\]`));
    assert.equal(state.lastFailureClass, PROVIDER_OVERLOADED_FAILURE_CLASS);
    assert.deepEqual(state.transientFailureBreakdown, { [PROVIDER_OVERLOADED_FAILURE_CLASS]: 1 });
    assert.match(warnings.join('\n'), /Reviewer provider-overloaded failure/);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('one capacity-tail stall backs off and selects an eligible alternate on the same head', () => {
  const { rootDir, db } = setupFixture();
  try {
    const repoPath = 'fixture-owner/fixture-repo';
    const prNumber = 1;
    const headSha = 'a'.repeat(40);
    const failureAt = '2000-01-01T00:00:00.000Z';
    db.prepare(`INSERT INTO reviewed_prs
      (repo, pr_number, reviewed_at, reviewer, pr_state, review_status, review_attempts, reviewer_head_sha)
      VALUES (?, ?, ?, 'codex', 'open', 'reviewing', 1, ?)`).run(repoPath, prNumber, failureAt, headSha);
    const getReviewRow = db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?');
    const before = getReviewRow.get(repoPath, prNumber);
    const error = '[reviewer-stalled] Command no output for 180000ms';
    const stdout = JSON.stringify({ type: 'error', message: 'Selected model is at capacity.' });
    const failureClass = reviewerSignalAwareFailureClass({ stdout }, error, null);
    assert.equal(failureClass, PROVIDER_OVERLOADED_FAILURE_CLASS);

    settleReviewerAttempt({
      rootDir, repoPath, prNumber, failureAt,
      reviewerHeadSha: headSha,
      reviewerModel: 'codex',
      result: { ok: false, error, failureClass },
      maxRemediationRounds: 1,
      statements: { markPendingUpstream: stmtMarkPendingUpstream(db), getReviewRow },
      log: { warn() {} },
    });

    const currentRow = getReviewRow.get(repoPath, prNumber);
    assert.equal(currentRow.review_status, 'pending-upstream');
    assert.equal(currentRow.review_attempts, before.review_attempts);
    const route = selectReviewerRouteForAttempt({
      rootDir, repoPath, prNumber, currentRow, headSha,
      baseRoute: { builderClass: 'claude-code', reviewerModel: 'codex' },
      env: {},
    });
    assert.equal(route.reviewerModel, 'gemini');
    assert.equal(route.reviewerModelFallback.failureClass, PROVIDER_OVERLOADED_FAILURE_CLASS);
    assert.equal(shouldBackoffReviewerSpawn(rootDir, {
      repo: repoPath, prNumber, reviewerModel: route.reviewerModel, now: failureAt,
    }).shouldBackoff, true);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('settleReviewerAttempt records HCP unavailable without burning attempts', () => {
  const { rootDir, db } = setupFixture();
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 195;
    const warnings = [];
    const statements = {
      markPosted: prepareMarkPosted(db),
      markFailed: stmtMarkBugFailed(db),
      releaseReviewLease: db.prepare(
        "UPDATE reviewed_prs SET review_status = 'pending', failed_at = ?, failure_message = ?, review_attempts = review_attempts + 1, reviewer_lease_expires_at = NULL WHERE repo = ? AND pr_number = ? AND review_status = 'reviewing'"
      ),
      markCascadeFailed: stmtMarkCascadeFailed(db),
      markPendingUpstream: stmtMarkPendingUpstream(db),
      getReviewRow: db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?'),
    };

    settleReviewerAttempt({
      rootDir,
      repoPath: repo,
      prNumber,
      result: {
        ok: false,
        error: 'HCP healthz http://127.0.0.1:8002/v1/healthz failed: timeout',
        failureClass: 'hcp-unavailable',
      },
      failureAt: '2026-09-03T20:00:00.000Z',
      maxRemediationRounds: 1,
      statements,
      log: { warn: (line) => warnings.push(line) },
    });

    const row = db.prepare(
      'SELECT review_status, review_attempts, failure_message FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get(repo, prNumber);
    const state = readCascadeState(rootDir, { repo, prNumber });

    assert.equal(row.review_status, 'pending-upstream');
    assert.equal(row.review_attempts, 0);
    assert.match(row.failure_message, /^\[hcp-unavailable\]/);
    assert.equal(state.lastFailureClass, 'hcp-unavailable');
    assert.deepEqual(state.transientFailureBreakdown, { 'hcp-unavailable': 1 });
    assert.match(warnings.join('\n'), /Reviewer hcp-unavailable failure/);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('settleReviewerAttempt records reviewer empty output without burning attempts', () => {
  const { rootDir, db } = setupFixture();
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 195;
    const warnings = [];
    const statements = {
      markPosted: prepareMarkPosted(db),
      markFailed: stmtMarkBugFailed(db),
      releaseReviewLease: db.prepare(
        "UPDATE reviewed_prs SET review_status = 'pending', failed_at = ?, failure_message = ?, review_attempts = review_attempts + 1, reviewer_lease_expires_at = NULL WHERE repo = ? AND pr_number = ? AND review_status = 'reviewing'"
      ),
      markCascadeFailed: stmtMarkCascadeFailed(db),
      markPendingUpstream: stmtMarkPendingUpstream(db),
      getReviewRow: db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?'),
    };

    settleReviewerAttempt({
      rootDir,
      repoPath: repo,
      prNumber,
      result: {
        ok: false,
        error: 'Gemini returned empty output.',
        failureClass: REVIEWER_EMPTY_OUTPUT_FAILURE_CLASS,
      },
      failureAt: '2026-07-24T20:10:18.541Z',
      maxRemediationRounds: 1,
      statements,
      log: { warn: (line) => warnings.push(line) },
    });

    const row = db.prepare(
      'SELECT review_status, review_attempts, failure_message FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get(repo, prNumber);
    const state = readCascadeState(rootDir, { repo, prNumber });

    assert.equal(row.review_status, 'pending-upstream');
    assert.equal(row.review_attempts, 0);
    assert.match(row.failure_message, new RegExp(`^\\[${REVIEWER_EMPTY_OUTPUT_FAILURE_CLASS}\\]`));
    assert.equal(state.lastFailureClass, REVIEWER_EMPTY_OUTPUT_FAILURE_CLASS);
    assert.deepEqual(state.transientFailureBreakdown, { [REVIEWER_EMPTY_OUTPUT_FAILURE_CLASS]: 1 });
    assert.match(warnings.join('\n'), /Reviewer reviewer-empty-output failure/);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('settleReviewerAttempt retries malformed reviewer artifacts without burning attempts', () => {
  const { rootDir, db } = setupFixture();
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 195;
    const warnings = [];
    const statements = {
      markPosted: prepareMarkPosted(db),
      markFailed: stmtMarkBugFailed(db),
      releaseReviewLease: db.prepare(
        "UPDATE reviewed_prs SET review_status = 'pending', failed_at = ?, failure_message = ?, review_attempts = review_attempts + 1, reviewer_lease_expires_at = NULL WHERE repo = ? AND pr_number = ? AND review_status = 'reviewing'"
      ),
      markCascadeFailed: stmtMarkCascadeFailed(db),
      markPendingUpstream: stmtMarkPendingUpstream(db),
      getReviewRow: db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?'),
    };

    settleReviewerAttempt({
      rootDir,
      repoPath: repo,
      prNumber,
      result: {
        ok: false,
        error: 'review artifact missing recognized Verdict value',
        failureClass: 'reviewer-output',
      },
      failureAt: '2026-08-17T20:10:18.541Z',
      maxRemediationRounds: 1,
      statements,
      log: { warn: (line) => warnings.push(line) },
    });

    const row = db.prepare(
      'SELECT review_status, review_attempts, failure_message, infra_auto_recover_attempts FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get(repo, prNumber);
    const state = readCascadeState(rootDir, { repo, prNumber });

    assert.equal(row.review_status, 'pending-upstream');
    assert.equal(row.review_attempts, 0);
    assert.equal(row.infra_auto_recover_attempts, 1);
    assert.match(row.failure_message, /^\[reviewer-output\] review artifact missing recognized Verdict value/);
    assert.equal(state.lastFailureClass, 'reviewer-output');
    assert.deepEqual(state.transientFailureBreakdown, { 'reviewer-output': 1 });
    assert.match(warnings.join('\n'), /Reviewer reviewer-output failure/);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('settleReviewerAttempt routes reviewer-timeout failures to pending-upstream when lease recovery is enabled', () => {
  const { rootDir, db } = setupFixture();
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 195;
    const statements = {
      markPosted: prepareMarkPosted(db),
      markFailed: stmtMarkBugFailed(db),
      releaseReviewLease: db.prepare(
        "UPDATE reviewed_prs SET review_status = 'pending', failed_at = ?, failure_message = ?, review_attempts = review_attempts + 1, reviewer_lease_expires_at = NULL WHERE repo = ? AND pr_number = ? AND review_status = 'reviewing'"
      ),
      markCascadeFailed: stmtMarkCascadeFailed(db),
      markPendingUpstream: stmtMarkPendingUpstream(db),
      getReviewRow: db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?'),
    };

    db.prepare("UPDATE reviewed_prs SET review_status = 'reviewing' WHERE repo = ? AND pr_number = ?").run(repo, prNumber);

    settleReviewerAttempt({
      rootDir,
      repoPath: repo,
      prNumber,
      result: {
        ok: false,
        error: 'Command failed after reviewer timeout',
        failureClass: 'reviewer-timeout',
      },
      failureAt: '2026-05-04T07:10:00.000Z',
      maxRemediationRounds: 1,
      leaseRecoveryEnabled: true,
      statements,
      log: { warn() {} },
    });

    const row = db.prepare(
      'SELECT review_status, review_attempts, failure_message, reviewer_lease_expires_at FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get(repo, prNumber);

    assert.equal(row.review_status, 'pending-upstream');
    assert.equal(row.review_attempts, 0);
    assert.equal(row.reviewer_lease_expires_at, null);
    assert.match(row.failure_message, /^\[reviewer-timeout\]/);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('settleReviewerAttempt requeues non-zero reviewer exits to pending when lease recovery is enabled', () => {
  const { rootDir, db } = setupFixture();
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 195;
    const statements = {
      markPosted: prepareMarkPosted(db),
      markFailed: stmtMarkBugFailed(db),
      releaseReviewLease: db.prepare(
        "UPDATE reviewed_prs SET review_status = 'pending', failed_at = ?, failure_message = ?, review_attempts = review_attempts + 1, reviewer_lease_expires_at = NULL WHERE repo = ? AND pr_number = ? AND review_status = 'reviewing'"
      ),
      markCascadeFailed: stmtMarkCascadeFailed(db),
      markPendingUpstream: stmtMarkPendingUpstream(db),
      getReviewRow: db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?'),
    };

    db.prepare("UPDATE reviewed_prs SET review_status = 'reviewing' WHERE repo = ? AND pr_number = ?").run(repo, prNumber);

    settleReviewerAttempt({
      rootDir,
      repoPath: repo,
      prNumber,
      result: {
        ok: false,
        error: 'Reviewer subprocess exited 17 with no GitHub post',
        failureClass: 'bug',
      },
      failureAt: '2026-05-04T07:10:00.000Z',
      maxRemediationRounds: 1,
      leaseRecoveryEnabled: true,
      statements,
      log: { warn() {} },
    });

    const row = db.prepare(
      'SELECT review_status, review_attempts, failure_message FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get(repo, prNumber);

    assert.equal(row.review_status, 'pending');
    assert.equal(row.review_attempts, 1);
    assert.match(row.failure_message, /^\[bug\]/);
    assert.match(row.failure_message, /Reviewer subprocess exited 17/);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('settleReviewerAttempt keeps kill-pending adapter failures failed despite lease recovery', () => {
  const { rootDir, db } = setupFixture();
  try {
    const repo = 'laceyenterprises/adversarial-review';
    const prNumber = 195;
    const statements = {
      markPosted: prepareMarkPosted(db),
      markFailed: stmtMarkBugFailed(db),
      releaseReviewLease: db.prepare(
        "UPDATE reviewed_prs SET review_status = 'pending', failed_at = ?, failure_message = ?, review_attempts = review_attempts + 1, reviewer_lease_expires_at = NULL WHERE repo = ? AND pr_number = ? AND review_status = 'reviewing'"
      ),
      markCascadeFailed: stmtMarkCascadeFailed(db),
      markPendingUpstream: stmtMarkPendingUpstream(db),
      getReviewRow: db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?'),
    };

    db.prepare("UPDATE reviewed_prs SET review_status = 'reviewing' WHERE repo = ? AND pr_number = ?").run(repo, prNumber);

    settleReviewerAttempt({
      rootDir,
      repoPath: repo,
      prNumber,
      result: {
        ok: false,
        error: 'terminal onSpawn process group 4245 termination failed: Reviewer process group 4245 survived SIGKILL',
        failureClass: 'bug',
        preventLeaseRecovery: true,
      },
      failureAt: '2026-05-04T07:10:00.000Z',
      maxRemediationRounds: 1,
      leaseRecoveryEnabled: true,
      statements,
      log: { warn() {} },
    });

    const row = db.prepare(
      'SELECT review_status, review_attempts, failure_message FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
    ).get(repo, prNumber);

    assert.equal(row.review_status, 'failed');
    assert.equal(row.review_attempts, 1);
    assert.match(row.failure_message, /^\[bug\]/);
    assert.match(row.failure_message, /survived SIGKILL/);
  } finally {
    db.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});
