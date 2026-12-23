import { legacyMint } from './helpers/github-adapter-token-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { extractReviewVerdict, normalizeReviewVerdict } from '../src/kernel/verdict.mjs';
import { postRemediationCommentWithCapture } from '../src/follow-up-remediation.mjs';
import { beginReviewerPass, completeReviewerPass } from '../src/reviewer-pass-tokens.mjs';
import { __test__ as reviewerTest } from '../src/reviewer.mjs';
import { ensureReviewStateSchema, openReviewStateDb } from '../src/review-state.mjs';
import { resolveFindingsCaptureIdentity } from '../src/findings-backlog.mjs';
import {
  captureReviewerBodyAfterPost,
  captureRemediationBodyAfterPost,
  findCapturedReviewerBody,
  resolveReviewerBotLogin,
  resolveReviewerBotLoginAliases,
  updateReviewerPassBodyCapture,
} from '../src/review-body-capture.mjs';

test('posted review capture persists the harness model and effort through token settlement', () => {
  const rootDir = makeRootDir();
  seedPass(rootDir);
  updateReviewerPassBodyCapture(rootDir, {
    repo: 'laceyenterprises/adversarial-review', prNumber: 42, attemptNumber: 1,
    passKind: 'first-pass', verdict: 'comment-only',
    bodyMd: '## Adversarial Review — Codex (codex-reviewer-lacey)\n\n> Reviewer: harness codex · model gpt-6-sol · effort high\n\n## Verdict\nComment only',
    execution: { harness: 'codex', model: 'gpt-6-sol', effort: 'high' },
  });
  completeReviewerPass(rootDir, {
    repo: 'laceyenterprises/adversarial-review', prNumber: 42, attemptNumber: 1,
    passKind: 'first-pass', status: 'completed', tokenUsage: { model: 'transcript-alias', input: 1, output: 1 },
  });
  const db = openReviewStateDb(rootDir);
  try {
    const row = db.prepare('SELECT reviewer_model, reasoning_effort FROM reviewer_passes WHERE pr_number = 42').get();
    assert.deepEqual(row, { reviewer_model: 'gpt-6-sol', reasoning_effort: 'high' });
  } finally {
    db.close();
  }
});

const { postGitHubReviewWithCapture } = reviewerTest;

function makeRootDir() {
  return mkdtempSync(path.join(tmpdir(), 'adversarial-review-body-capture-'));
}

function seedPass(rootDir, {
  repo = 'laceyenterprises/adversarial-review',
  prNumber = 42,
  attemptNumber = 1,
  reviewerClass = 'codex',
  reviewerModel = reviewerClass,
  passKind = 'first-pass',
  startedAt = '2026-05-29T12:00:00.000Z',
  headSha = null,
} = {}) {
  beginReviewerPass(rootDir, {
    repo,
    prNumber,
    attemptNumber,
    reviewerClass,
    reviewerModel,
    passKind,
    startedAt,
    headSha,
  });
  return { repo, prNumber, attemptNumber, passKind };
}

function readPass(rootDir, { repo, prNumber, attemptNumber, passKind }) {
  const db = openReviewStateDb(rootDir);
  try {
    ensureReviewStateSchema(db);
    return db.prepare(
      `SELECT verdict, body_md, gh_comment_id, body_captured_at, metadata_json
         FROM reviewer_passes
        WHERE repo = ? AND pr_number = ? AND attempt_number = ? AND pass_kind = ?`
    ).get(repo, prNumber, attemptNumber, passKind);
  } finally {
    db.close();
  }
}

test('contradictory review capture records the machine-readable inconsistency fact', async t => {
  const rootDir = makeRootDir();
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const key = seedPass(rootDir, { repo: 'example/project', prNumber: 7 });
  const body = '## Summary\nSynthetic review.\n\n## Blocking issues\n- None.\n\n## Non-blocking issues\n- None.\n\n## Verdict\nTwo blocking issues remain: lost writes and a broken command.\n\nComment only';
  await captureReviewerBodyAfterPost(rootDir, {
    ...key, reviewerModel: 'codex', reviewBody: body, verdict: 'request-changes',
    knownGitHubArtifact: { id: '700', commitId: 'a'.repeat(40) },
    log: { warn() {}, error() {} },
  });
  const row = readPass(rootDir, key);
  assert.equal(row.verdict, 'request-changes');
  assert.equal(JSON.parse(row.metadata_json).verdict_inconsistent, true);
});

function writeLegacyUnverifiedCapture(rootDir, {
  repo,
  prNumber,
  attemptNumber,
  passKind,
  bodyMd,
  capturedAt,
}) {
  const db = openReviewStateDb(rootDir);
  try {
    ensureReviewStateSchema(db);
    db.prepare(
      `UPDATE reviewer_passes
          SET body_md = ?,
              gh_comment_id = NULL,
              body_captured_at = ?,
              metadata_json = '{}'
        WHERE repo = ? AND pr_number = ? AND attempt_number = ? AND pass_kind = ?`
    ).run(bodyMd, capturedAt, repo, prNumber, attemptNumber, passKind);
  } finally {
    db.close();
  }
}

async function withEnv(overrides, fn) {
  const previous = {};
  for (const [key, value] of Object.entries(overrides)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function makeLog() {
  const warnings = [];
  const errors = [];
  return {
    warnings,
    errors,
    warn(message) { warnings.push(String(message)); },
    error(message) { errors.push(String(message)); },
  };
}

test('normalizeReviewVerdict handles comment-only and request-changes fixtures', () => {
  assert.equal(normalizeReviewVerdict(extractReviewVerdict('## Verdict\n\nComment only')), 'comment-only');
  assert.equal(normalizeReviewVerdict(extractReviewVerdict('## Verdict\n\nRequest changes')), 'request-changes');
});

test('resolveReviewerBotLogin maps MHX-09 reviewer classes onto existing reviewer bots', () => {
  assert.equal(resolveReviewerBotLogin('gemini'), 'lacey-gemini-reviewer[bot]');
  assert.equal(resolveReviewerBotLogin('pi'), 'lacey-codex-reviewer[bot]');
  assert.equal(resolveReviewerBotLogin('opencode'), 'lacey-codex-reviewer[bot]');
  assert.equal(resolveReviewerBotLogin('hermes'), 'lacey-codex-reviewer[bot]');
});

test('resolveReviewerBotLoginAliases keeps cross-model reviewer aliases on codex', () => {
  for (const reviewer of ['pi', 'opencode', 'hermes']) {
    assert.deepEqual(resolveReviewerBotLoginAliases(reviewer), [
      'lacey-codex-reviewer[bot]',
      'codex-reviewer-lacey',
    ]);
  }
});

test('captured reviewer body lookup propagates database open errors', () => {
  const rootDir = makeRootDir();
  mkdirSync(path.join(rootDir, 'data', 'reviews.db'), { recursive: true });

  assert.throws(() => findCapturedReviewerBody(rootDir, {
    repo: 'laceyenterprises/adversarial-review',
    prNumber: 42,
    attemptNumber: 1,
    headSha: 'abc123',
    reviewerModel: 'codex',
  }));
});

test('headed reviewer post propagates sqlite-busy captured body lookup exhaustion', async () => {
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, {
    passKind: 'first-pass',
    reviewerClass: 'codex',
    headSha: 'reviewed-head-sha',
  });
  let postCalls = 0;

  await withEnv({
    GH_CODEX_REVIEWER_TOKEN: 'token',
    DISMISS_STALE_REQUEST_CHANGES_ON_RESOLVED: '0',
  }, async () => {
    await assert.rejects(
      postGitHubReviewWithCapture({
        rootDir,
        repo: pass.repo,
        prNumber: pass.prNumber,
        attemptNumber: pass.attemptNumber,
        reviewerModel: 'codex',
        reviewerHeadSha: 'reviewed-head-sha',
        reviewBody: '## Verdict\n\nComment only\n\nDo not post after busy captured lookup',
        botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
        passKind: 'first-pass',
        findCapturedReviewerBodyImpl: () => {
          const err = new Error('database is locked');
          err.code = 'SQLITE_BUSY';
          throw err;
        },
        findPendingReviewerBodyCaptureImpl: () => {
          throw new Error('pending lookup should not run after captured lookup exhaustion');
        },
        execFileImpl: async () => {
          postCalls += 1;
          throw new Error('GitHub post should not run after captured lookup exhaustion');
        },
        sqliteBusyRetryDelaysMs: [0, 0],
        sqliteBusySleepImpl: () => {},
      }),
      /database is locked/
    );
  });

  assert.equal(postCalls, 0);
});

test('reviewer happy path captures verdict, body, gh_comment_id, and timestamp', async () => {
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, { passKind: 'first-pass', reviewerClass: 'codex' });
  const reviewBody = '## Verdict\n\nComment only\n\nBody text';
  const calls = [];

  await withEnv({
    GH_CODEX_REVIEWER_TOKEN: 'token',
    DISMISS_STALE_REQUEST_CHANGES_ON_RESOLVED: '0',
  }, () => postGitHubReviewWithCapture({
    rootDir,
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    reviewerModel: 'codex',
    reviewBody,
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
    passKind: 'first-pass',
    postedAt: '2026-05-29T12:01:00.000Z',
    execFileImpl: async (command, args) => {
      calls.push([command, ...args]);
      if (args[0] === 'pr' && args[1] === 'review') return { stdout: '', stderr: '' };
      return {
        stdout: `${JSON.stringify({ id: 501, login: 'lacey-codex-reviewer[bot]', created_at: '2026-05-29T12:00:30.000Z', body: reviewBody })}\n`,
        stderr: '',
      };
    },
  }));

  const row = readPass(rootDir, pass);
  assert.equal(row.verdict, 'comment-only');
  assert.equal(row.body_md, reviewBody);
  assert.equal(row.gh_comment_id, '501');
  assert.ok(row.body_captured_at);
  assert.equal(calls[0][1], 'pr');
  assert.equal(calls[1][1], 'api');
});

for (const [label, text] of [['a literal Unicode escape', '\\u0000'], ['an actual ESC character', '\x1b'], ['an actual NUL byte', '\0']]) {
  test(`exact-head review transport and capture preserve ${label}`, async t => {
    const rootDir = makeRootDir();
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const headSha = 'a'.repeat(40);
    const pass = seedPass(rootDir, { headSha });
    const reviewBody = `## Blocking issues\n- Reject inputs containing \`${text}\`.\n\n## Verdict\nRequest changes`;
    let storedReview;
    await withEnv({ GH_CODEX_REVIEWER_TOKEN: 'token' }, () => postGitHubReviewWithCapture({
      rootDir, ...pass, reviewerModel: 'codex', reviewerHeadSha: headSha,
      reviewBody, botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
      prepareReviewWrite: async () => {},
      hygieneOptions: { getConfigImpl: () => [pass.repo], execFileImpl: async () => ({ stdout: '{"status":"clean"}' }) },
      emitReviewedAttestationImpl: async () => ({}),
      execFileImpl: async (command, args, { input }) => {
        assert.equal(command, 'gh');
        assert.deepEqual(args, ['api', '--method', 'POST',
          `repos/${pass.repo}/pulls/${pass.prNumber}/reviews`, '--input', '-', '--jq', '{id, commit_id}']);
        storedReview = JSON.stringify({ id: 502, ...JSON.parse(input) });
        const { id, commit_id } = JSON.parse(storedReview);
        const renderStdout = json => json.replaceAll('\\u0000', '^@').replaceAll('\\u001b', '^[');
        const receipt = JSON.stringify({ id, commit_id });
        assert.notEqual(renderStdout(storedReview), storedReview);
        assert.equal(renderStdout(receipt), receipt);
        return { stdout: renderStdout(receipt), stderr: '' };
      },
    }));
    const verifiedBody = JSON.parse(storedReview).body;
    assert.equal(verifiedBody, reviewBody);
    const captured = readPass(rootDir, pass);
    assert.equal(captured.body_md, verifiedBody);
    assert.equal(captured.gh_comment_id, '502');
    assert.equal(resolveFindingsCaptureIdentity({ rootDir, ...pass, headSha, verifiedBody }).headSha, headSha);
  });
}

test('headed reviewer retry after capture does not post or recapture before attestation', async () => {
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, {
    passKind: 'first-pass',
    reviewerClass: 'codex',
    headSha: 'reviewed-head-sha',
  });
  const reviewBody = '## Verdict\n\nComment only\n\nCaptured before attestation';
  let postCalls = 0;
  let apiCalls = 0;
  const queued = [];

  await withEnv({ GH_CODEX_REVIEWER_TOKEN: 'token' }, async () => {
    await postGitHubReviewWithCapture({
      rootDir,
      repo: pass.repo,
      prNumber: pass.prNumber,
      attemptNumber: pass.attemptNumber,
      reviewerModel: 'codex',
      reviewerHeadSha: 'reviewed-head-sha',
      reviewBody,
      botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
      passKind: 'first-pass',
      postedAt: '2026-05-29T12:01:00.000Z',
      execFileImpl: async (_command, args) => {
        if (args[0] === 'api' && args[1] === '--method') {
          postCalls += 1;
        }
        if (args[0] === 'api') {
          apiCalls += 1;
          return {
            stdout: `${JSON.stringify({
              id: 502,
              login: 'lacey-codex-reviewer[bot]',
              commit_id: 'reviewed-head-sha',
              created_at: '2026-05-29T12:01:02.000Z',
              body: reviewBody,
            })}\n`,
            stderr: '',
          };
        }
        throw new Error(`unexpected command: ${args.join(' ')}`);
      },
      emitReviewedAttestationImpl: async () => {
        throw new Error('attestation bounce');
      },
      enqueuePendingReviewedAttestationImpl: (_rootDir, args, err) => {
        queued.push({ args, err });
      },
    });
  });

  const row = readPass(rootDir, pass);
  assert.equal(row.body_md, reviewBody);
  assert.equal(row.gh_comment_id, '502');
  assert.equal(queued.length, 1);
  assert.equal(queued[0].args.reviewBody, reviewBody);
  assert.match(queued[0].err.message, /attestation bounce/);

  const attestations = [];
  await withEnv({ GH_CODEX_REVIEWER_TOKEN: undefined }, () => postGitHubReviewWithCapture({
    rootDir,
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    reviewerModel: 'codex',
    reviewerHeadSha: 'reviewed-head-sha',
    reviewBody: 'this retry body should not be posted',
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
    passKind: 'first-pass',
    execFileImpl: async (_command, args) => {
      throw new Error(`already-captured retry should not call gh: ${args.join(' ')}`);
    },
    emitReviewedAttestationImpl: async (payload) => { attestations.push(payload); },
  }));

  assert.equal(postCalls, 1);
  assert.ok(apiCalls >= 1);
  assert.equal(attestations.length, 1);
  assert.equal(attestations[0].reviewBody, reviewBody);
});

test('headed reviewer post retries sqlite-busy pending capture lookup before recovering', async () => {
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, {
    passKind: 'first-pass',
    reviewerClass: 'codex',
    headSha: 'reviewed-head-sha',
  });
  const pendingBody = '## Verdict\n\nComment only\n\nRecovered pending local capture';
  const log = makeLog();
  const attestations = [];
  let postCalls = 0;
  let captureCalls = 0;
  let lookupCalls = 0;

  await withEnv({ GH_CODEX_REVIEWER_TOKEN: 'token' }, () => postGitHubReviewWithCapture({
    rootDir,
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    reviewerModel: 'codex',
    reviewerHeadSha: 'reviewed-head-sha',
    reviewBody: '## Verdict\n\nComment only\n\nNew reviewer body should not be posted',
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
    passKind: 'first-pass',
    log,
    findCapturedReviewerBodyImpl: () => null,
    findPendingReviewerBodyCaptureImpl: () => {
      lookupCalls += 1;
      if (lookupCalls === 1) {
        const err = new Error('database is locked');
        err.code = 'SQLITE_BUSY';
        throw err;
      }
      return {
        bodyMd: pendingBody,
        postedAt: '2026-05-29T12:00:00.000Z',
        metadata: {},
      };
    },
    captureReviewerBodyAfterPostImpl: async () => {
      captureCalls += 1;
    },
    emitReviewedAttestationImpl: async (payload) => { attestations.push(payload); },
    execFileImpl: async (_command, args) => {
      if (args[0] === 'api' && args[1] === '--method') {
        postCalls += 1;
        return {
          stdout: `${JSON.stringify({
            id: 507,
            login: 'lacey-codex-reviewer[bot]',
            commit_id: 'reviewed-head-sha',
            created_at: '2026-05-29T12:01:02.000Z',
            body: pendingBody,
          })}\n`,
          stderr: '',
        };
      }
      throw new Error(`unexpected command: ${args.join(' ')}`);
    },
    sqliteBusyRetryDelaysMs: [0],
    sqliteBusySleepImpl: () => {},
  }));

  assert.equal(lookupCalls, 2);
  assert.equal(postCalls, 0);
  assert.equal(captureCalls, 1);
  assert.equal(attestations.length, 1);
  assert.match(log.warnings.join('\n'), /pending-review-body-capture/);
  assert.equal(attestations[0].reviewBody, pendingBody);
});

test('headed reviewer post propagates sqlite-busy pending capture lookup exhaustion', async () => {
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, {
    passKind: 'first-pass',
    reviewerClass: 'codex',
    headSha: 'reviewed-head-sha',
  });
  let lookupCalls = 0;
  let postCalls = 0;

  await withEnv({ GH_CODEX_REVIEWER_TOKEN: 'token' }, async () => {
    await assert.rejects(
      postGitHubReviewWithCapture({
        rootDir,
        repo: pass.repo,
        prNumber: pass.prNumber,
        attemptNumber: pass.attemptNumber,
        reviewerModel: 'codex',
        reviewerHeadSha: 'reviewed-head-sha',
        reviewBody: '## Verdict\n\nComment only\n\nDo not orphan this post',
        botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
        passKind: 'first-pass',
        findCapturedReviewerBodyImpl: () => null,
        findPendingReviewerBodyCaptureImpl: () => {
          lookupCalls += 1;
          const err = new Error('database is locked');
          err.code = 'SQLITE_BUSY';
          throw err;
        },
        captureReviewerBodyAfterPostImpl: async () => {
          throw new Error('capture should not run after lookup exhaustion');
        },
        emitReviewedAttestationImpl: async () => {
          throw new Error('attestation should not run after lookup exhaustion');
        },
        execFileImpl: async () => {
          postCalls += 1;
          throw new Error('GitHub post should not run after lookup exhaustion');
        },
        sqliteBusyRetryDelaysMs: [0, 0],
        sqliteBusySleepImpl: () => {},
      }),
      /database is locked/
    );
  });

  assert.equal(lookupCalls, 3);
  assert.equal(postCalls, 0);
});

test('headed reviewer post propagates sqlite-busy capture after verified post', async () => {
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, {
    passKind: 'first-pass',
    reviewerClass: 'codex',
    headSha: 'reviewed-head-sha',
  });
  const reviewBody = '## Verdict\n\nRequest changes\n\nVerified post should still queue follow-up';
  const attestations = [];
  let postCalls = 0;

  await withEnv({ GH_CODEX_REVIEWER_TOKEN: 'token' }, async () => {
    await assert.rejects(
      postGitHubReviewWithCapture({
        rootDir,
        repo: pass.repo,
        prNumber: pass.prNumber,
        attemptNumber: pass.attemptNumber,
        reviewerModel: 'codex',
        reviewerHeadSha: 'reviewed-head-sha',
        reviewBody,
        botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
        passKind: 'first-pass',
        findCapturedReviewerBodyImpl: () => null,
        findPendingReviewerBodyCaptureImpl: () => null,
        captureReviewerBodyAfterPostImpl: async () => {
          const err = new Error('database is locked');
          err.code = 'SQLITE_BUSY';
          throw err;
        },
        emitReviewedAttestationImpl: async (payload) => { attestations.push(payload); },
        execFileImpl: async (_command, args) => {
          if (args[0] === 'api' && args[1] === '--method') {
            postCalls += 1;
            return {
              stdout: `${JSON.stringify({
                id: 508,
                login: 'lacey-codex-reviewer[bot]',
                commit_id: 'reviewed-head-sha',
                created_at: '2026-05-29T12:02:02.000Z',
                body: reviewBody,
              })}\n`,
              stderr: '',
            };
          }
          throw new Error(`unexpected command: ${args.join(' ')}`);
        },
      }),
      /database is locked/
    );
  });

  assert.equal(postCalls, 1);
  assert.equal(attestations.length, 0);
});

test('unheaded reviewer retry reuses captured body without double-posting', async () => {
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, { passKind: 'first-pass', reviewerClass: 'codex' });
  const reviewBody = '## Verdict\n\nComment only\n\nUnheaded body';
  let postCalls = 0;
  let apiCalls = 0;
  const log = makeLog();

  await withEnv({
    GH_CODEX_REVIEWER_TOKEN: 'token',
    DISMISS_STALE_REQUEST_CHANGES_ON_RESOLVED: '0',
  }, () => postGitHubReviewWithCapture({
    rootDir,
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    reviewerModel: 'codex',
    reviewBody,
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
    passKind: 'first-pass',
    postedAt: '2026-05-29T12:01:00.000Z',
    log,
    execFileImpl: async (_command, args) => {
      if (args[0] === 'pr' && args[1] === 'review') {
        postCalls += 1;
        return { stdout: '', stderr: '' };
      }
      if (args[0] === 'api') {
        apiCalls += 1;
        return {
          stdout: `${JSON.stringify({
            id: 503,
            login: 'lacey-codex-reviewer[bot]',
            created_at: '2026-05-29T12:01:03.000Z',
            body: reviewBody,
          })}\n`,
          stderr: '',
        };
      }
      throw new Error(`unexpected command: ${args.join(' ')}`);
    },
  }));

  const row = readPass(rootDir, pass);
  assert.equal(row.body_md, reviewBody);
  assert.equal(row.gh_comment_id, '503');

  await withEnv({ GH_CODEX_REVIEWER_TOKEN: undefined }, () => postGitHubReviewWithCapture({
    rootDir,
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    reviewerModel: 'codex',
    reviewBody: 'this retry body should not be posted',
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
    passKind: 'first-pass',
    log,
    execFileImpl: async (_command, args) => {
      throw new Error(`already-captured unheaded retry should not call gh: ${args.join(' ')}`);
    },
  }));

  assert.equal(postCalls, 1);
  assert.equal(apiCalls, 1);
  assert.match(log.warnings.at(-1), /reviewed attestation skipped/);
});

test('reviewer capture falls back to lookup when exact-head post response is unverified', async () => {
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, {
    passKind: 'first-pass',
    reviewerClass: 'codex',
    headSha: 'reviewed-head-sha',
  });
  const reviewBody = '## Verdict\n\nRequest changes\n\nBody text';
  const calls = [];
  const log = makeLog();

  await withEnv({
    GH_CODEX_REVIEWER_TOKEN: 'token',
    DISMISS_STALE_REQUEST_CHANGES_ON_RESOLVED: '0',
  }, () => postGitHubReviewWithCapture({
    rootDir,
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    reviewerModel: 'codex',
    reviewerHeadSha: 'reviewed-head-sha',
    reviewBody,
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
    passKind: 'first-pass',
    postedAt: '2026-05-29T12:01:00.000Z',
    lookupRetryBackoffMs: [0, 0],
    sleepImpl: async () => {},
    log,
    emitReviewedAttestationImpl: async () => {},
    execFileImpl: async (_command, args) => {
      calls.push(args);
      if (args[0] === 'api' && args[1] === '--method') {
        return {
          stdout: JSON.stringify({
            id: 503,
            commit_id: 'stale-head-sha',
          }),
          stderr: '',
        };
      }
      if (args[0] === 'api') {
        return {
          stdout: `${JSON.stringify({
            id: 504,
            login: 'lacey-codex-reviewer[bot]',
            commit_id: 'reviewed-head-sha',
            created_at: '2026-05-29T12:01:02.000Z',
            body: reviewBody,
          })}\n`,
          stderr: '',
        };
      }
      throw new Error(`unexpected command: ${args.join(' ')}`);
    },
  }));

  const row = readPass(rootDir, pass);
  assert.equal(row.body_md, reviewBody);
  assert.equal(row.gh_comment_id, '504');
  assert.equal(JSON.parse(row.metadata_json).reviewBodyCapture.status, 'verified-github-artifact');
  assert.deepEqual(calls.map((args) => args[0]), ['api', 'api']);
  assert.match(log.warnings.join('\n'), /returned an unverified artifact/);
});

test('strict reviewer capture retries until GitHub exposes the reviewed-head artifact', async () => {
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, { passKind: 'first-pass', reviewerClass: 'codex' });
  const reviewBody = '## Verdict\n\nComment only\n\nEventually visible body';
  const apiCalls = [];
  const sleeps = [];

  await withEnv({ GH_CODEX_REVIEWER_TOKEN: 'token' }, () => captureReviewerBodyAfterPost(rootDir, {
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    reviewerModel: 'codex',
    reviewerHeadSha: 'reviewed-head-sha',
    reviewBody,
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
    verdict: 'comment-only',
    passKind: 'first-pass',
    postedAt: '2026-05-29T12:01:00.000Z',
    env: process.env,
    requireGitHubArtifact: true,
    lookupRetryBackoffMs: [25, 50],
    sleepImpl: async (ms) => { sleeps.push(ms); },
    execFileImpl: async (_command, args) => {
      apiCalls.push(args);
      if (apiCalls.length < 3) return { stdout: '', stderr: '' };
      return {
        stdout: `${JSON.stringify({
          id: 504,
          login: 'lacey-codex-reviewer[bot]',
          commit_id: 'reviewed-head-sha',
          created_at: '2026-05-29T12:01:12.000Z',
          body: reviewBody,
        })}\n`,
        stderr: '',
      };
    },
  }));

  const row = readPass(rootDir, pass);
  assert.equal(row.body_md, reviewBody);
  assert.equal(row.gh_comment_id, '504');
  assert.equal(apiCalls.length, 3);
  assert.deepEqual(sleeps, [25, 50]);
});

test('strict reviewer capture falls back when known exact-head artifact is invalid', async () => {
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, { passKind: 'first-pass', reviewerClass: 'codex' });
  const reviewBody = '## Verdict\n\nComment only\n\nKnown artifact fallback body';
  const log = makeLog();

  await withEnv({ GH_CODEX_REVIEWER_TOKEN: 'token' }, () => captureReviewerBodyAfterPost(rootDir, {
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    reviewerModel: 'codex',
    reviewerHeadSha: 'reviewed-head-sha',
    reviewBody,
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
    verdict: 'comment-only',
    passKind: 'first-pass',
    postedAt: '2026-05-29T12:01:00.000Z',
    env: process.env,
    requireGitHubArtifact: true,
    knownGitHubArtifact: { id: 999, commitId: 'stale-head-sha' },
    log,
    execFileImpl: async () => ({
      stdout: `${JSON.stringify({
        id: 505,
        login: 'lacey-codex-reviewer[bot]',
        commit_id: 'reviewed-head-sha',
        created_at: '2026-05-29T12:01:12.000Z',
        body: reviewBody,
      })}\n`,
      stderr: '',
    }),
  }));

  const row = readPass(rootDir, pass);
  assert.equal(row.body_md, reviewBody);
  assert.equal(row.gh_comment_id, '505');
  assert.equal(JSON.parse(row.metadata_json).reviewBodyCapture.status, 'verified-github-artifact');
  assert.match(log.warnings.join('\n'), /invalid exact-head GitHub review artifact/);
});

test('strict reviewer capture retries transient gh api lookup failures before stamping the pass', async () => {
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, { passKind: 'first-pass', reviewerClass: 'codex' });
  const reviewBody = '## Verdict\n\nComment only\n\nTransient lookup body';
  const sleeps = [];
  let apiCalls = 0;

  await withEnv({ GH_CODEX_REVIEWER_TOKEN: 'token' }, () => captureReviewerBodyAfterPost(rootDir, {
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    reviewerModel: 'codex',
    reviewerHeadSha: 'reviewed-head-sha',
    reviewBody,
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
    verdict: 'comment-only',
    passKind: 'first-pass',
    postedAt: '2026-05-29T12:01:00.000Z',
    env: process.env,
    requireGitHubArtifact: true,
    lookupRetryBackoffMs: [10],
    sleepImpl: async (ms) => { sleeps.push(ms); },
    execFileImpl: async (_command, args) => {
      apiCalls += 1;
      if (apiCalls === 1) {
        const err = new Error('Post "https://api.github.com": net/http: TLS handshake timeout');
        err.code = 'ETIMEDOUT';
        err.stderr = 'TLS handshake timeout';
        throw err;
      }
      return {
        stdout: `${JSON.stringify({
          id: 505,
          login: 'lacey-codex-reviewer[bot]',
          commit_id: 'reviewed-head-sha',
          created_at: '2026-05-29T12:01:05.000Z',
          body: reviewBody,
        })}\n`,
        stderr: '',
      };
    },
  }));

  const row = readPass(rootDir, pass);
  assert.equal(row.body_md, reviewBody);
  assert.equal(row.gh_comment_id, '505');
  assert.equal(apiCalls, 2);
  assert.deepEqual(sleeps, [10]);
});

test('pending reviewer capture reattaches a landed review without double-posting', async () => {
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, {
    passKind: 'first-pass',
    reviewerClass: 'codex',
    headSha: 'reviewed-head-sha',
  });
  const reviewBody = '## Verdict\n\nRequest changes\n\nRecoverable body';
  const calls = [];

  // Pre-exact-head deployments could leave a local pending capture after the
  // remote review landed. New writes carry GitHub's exact-head response, but
  // recovery of those legacy rows must still reattach without a duplicate post.
  writeLegacyUnverifiedCapture(rootDir, {
    ...pass,
    bodyMd: reviewBody,
    capturedAt: '2026-05-29T12:01:00.000Z',
  });

  await withEnv({ GH_CODEX_REVIEWER_TOKEN: 'token' }, async () => {
    await postGitHubReviewWithCapture({
      rootDir,
      repo: pass.repo,
      prNumber: pass.prNumber,
      attemptNumber: pass.attemptNumber,
      reviewerModel: 'codex',
      reviewerHeadSha: 'reviewed-head-sha',
      reviewBody: 'this body would be a duplicate if posted',
      botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
      passKind: 'first-pass',
      lookupRetryBackoffMs: [],
      emitReviewedAttestationImpl: async () => ({}),
      execFileImpl: async (_command, args) => {
        calls.push(args[0]);
        return {
          stdout: `${JSON.stringify({
            id: 506,
            login: 'lacey-codex-reviewer[bot]',
            commit_id: 'reviewed-head-sha',
            created_at: '2026-05-29T12:01:02.000Z',
            body: reviewBody,
          })}\n`,
          stderr: '',
        };
      },
    });
  });

  const row = readPass(rootDir, pass);
  assert.equal(row.body_md, reviewBody);
  assert.equal(row.gh_comment_id, '506');
  assert.equal(JSON.parse(row.metadata_json).reviewBodyCapture.status, 'verified-github-artifact');
  assert.deepEqual(calls, ['api']);
});

test('pending reviewer capture does not leak across attempt boundaries', async () => {
  const rootDir = makeRootDir();
  const previousPass = seedPass(rootDir, {
    attemptNumber: 1,
    passKind: 'rereview',
    reviewerClass: 'codex',
    headSha: 'reviewed-head-sha',
  });
  const currentPass = seedPass(rootDir, {
    repo: previousPass.repo,
    prNumber: previousPass.prNumber,
    attemptNumber: 2,
    passKind: 'rereview',
    reviewerClass: 'codex',
    headSha: 'reviewed-head-sha',
  });
  const oldBody = '## Verdict\n\nRequest changes\n\nOld pending body';
  const newBody = '## Verdict\n\nComment only\n\nFresh attempt body';
  writeLegacyUnverifiedCapture(rootDir, {
    ...previousPass,
    bodyMd: oldBody,
    capturedAt: '2026-05-29T12:01:00.000Z',
  });
  const calls = [];

  await withEnv({
    GH_CODEX_REVIEWER_TOKEN: 'token',
    DISMISS_STALE_REQUEST_CHANGES_ON_RESOLVED: '0',
  }, () => postGitHubReviewWithCapture({
    rootDir,
    repo: currentPass.repo,
    prNumber: currentPass.prNumber,
    attemptNumber: currentPass.attemptNumber,
    reviewerModel: 'codex',
    reviewerHeadSha: 'reviewed-head-sha',
    reviewBody: newBody,
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
    passKind: 'rereview',
    postedAt: '2026-05-29T12:03:00.000Z',
    lookupRetryBackoffMs: [],
    emitReviewedAttestationImpl: async () => ({}),
    execFileImpl: async (_command, args) => {
      calls.push(args[0]);
      if (args[0] === 'pr' && args[1] === 'review') return { stdout: '', stderr: '' };
      return {
        stdout: `${JSON.stringify({
          id: 508,
          login: 'lacey-codex-reviewer[bot]',
          commit_id: 'reviewed-head-sha',
          created_at: '2026-05-29T12:03:03.000Z',
          body: newBody,
        })}\n`,
        stderr: '',
      };
    },
  }));

  const oldRow = readPass(rootDir, previousPass);
  assert.equal(oldRow.body_md, oldBody);
  assert.equal(oldRow.gh_comment_id, null);

  const newRow = readPass(rootDir, currentPass);
  assert.equal(newRow.body_md, newBody);
  assert.equal(newRow.gh_comment_id, '508');
  assert.deepEqual(calls, ['api']);
});

test('legacy unverified reviewer capture is recovered before another review post', async () => {
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, {
    passKind: 'first-pass',
    reviewerClass: 'codex',
    headSha: 'reviewed-head-sha',
  });
  const reviewBody = '## Verdict\n\nComment only\n\nLegacy unverified body';
  const calls = [];
  writeLegacyUnverifiedCapture(rootDir, {
    ...pass,
    bodyMd: reviewBody,
    capturedAt: '2026-05-29T12:01:00.000Z',
  });

  await withEnv({ GH_CODEX_REVIEWER_TOKEN: 'token' }, () => postGitHubReviewWithCapture({
    rootDir,
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    reviewerModel: 'codex',
    reviewerHeadSha: 'reviewed-head-sha',
    reviewBody: 'this body would be a duplicate if posted',
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
    passKind: 'first-pass',
    lookupRetryBackoffMs: [],
    emitReviewedAttestationImpl: async () => ({}),
    execFileImpl: async (_command, args) => {
      calls.push(args[0]);
      if (args[0] === 'pr' && args[1] === 'review') {
        throw new Error('duplicate review post should not be attempted');
      }
      return {
        stdout: `${JSON.stringify({
          id: 507,
          login: 'lacey-codex-reviewer[bot]',
          commit_id: 'reviewed-head-sha',
          created_at: '2026-05-29T12:01:02.000Z',
          body: reviewBody,
        })}\n`,
        stderr: '',
      };
    },
  }));

  const row = readPass(rootDir, pass);
  assert.equal(row.body_md, reviewBody);
  assert.equal(row.gh_comment_id, '507');
  assert.equal(JSON.parse(row.metadata_json).reviewBodyCapture.status, 'verified-github-artifact');
  assert.deepEqual(calls, ['api']);
});

test('reviewer capture accepts legacy PAT-backed reviewer login aliases', async () => {
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, { passKind: 'first-pass', reviewerClass: 'codex' });
  const reviewBody = '## Verdict\n\nComment only\n\nLegacy author body';

  await withEnv({ GH_CODEX_REVIEWER_TOKEN: 'token' }, () => postGitHubReviewWithCapture({
    rootDir,
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    reviewerModel: 'codex',
    reviewBody,
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
    passKind: 'first-pass',
    postedAt: '2026-05-29T12:01:00.000Z',
    execFileImpl: async (_command, args) => (
      args[0] === 'pr'
        ? { stdout: '', stderr: '' }
        : { stdout: `${JSON.stringify({ id: 502, login: 'codex-reviewer-lacey', created_at: '2026-05-29T12:00:30.000Z', body: reviewBody })}\n` }
    ),
  }));

  const row = readPass(rootDir, pass);
  assert.equal(row.body_md, reviewBody);
  assert.equal(row.gh_comment_id, '502');
});

test('shared pre-write helper runs before the GitHub review mutation', async () => {
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, { reviewerClass: 'claude' });
  const events = [];

  await withEnv({ GH_CLAUDE_REVIEWER_TOKEN: 'token' }, () => postGitHubReviewWithCapture({
    rootDir,
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    reviewerModel: 'claude',
    reviewBody: '## Verdict\n\nComment only\n\nOrdered write',
    botTokenEnv: 'GH_CLAUDE_REVIEWER_TOKEN',
    passKind: 'first-pass',
    postedAt: '2026-05-29T12:01:00.000Z',
    prepareReviewWrite: async (payload) => {
      events.push({ kind: 'prepare', payload });
      return { cleared: 0, listed: 0 };
    },
    execFileImpl: async (_command, args) => {
      events.push({ kind: 'exec', args });
      if (args[0] === 'pr' && args[1] === 'review') return { stdout: '', stderr: '' };
      return {
        stdout: `${JSON.stringify({ id: 911, login: 'lacey-claude-reviewer[bot]', created_at: '2026-05-29T12:00:30.000Z', body: '## Verdict\n\nComment only\n\nOrdered write' })}\n`,
        stderr: '',
      };
    },
  }));

  assert.equal(events[0].kind, 'prepare');
  assert.deepEqual(events[1], {
    kind: 'exec',
    args: ['pr', 'review', String(pass.prNumber), '--repo', pass.repo, '--comment', '--body', '## Verdict\n\nComment only\n\nOrdered write'],
  });
});

test('reviewer capture uses the refreshed token after a 401-triggered post retry', async () => {
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, { reviewerClass: 'codex' });
  const reviewBody = '## Verdict\n\nComment only\n\nRetried body';
  const seen = [];

  await withEnv({
    GH_CODEX_REVIEWER_TOKEN: 'ghs_stale_token',
    CODEX_REVIEWER_AUTH_VIA_BROKER: 'true',
    OAUTH_BROKER_CODEX_REVIEWER_EXPECTED_APP_ID: '333',
    OAUTH_BROKER_CODEX_REVIEWER_EXPECTED_INSTALLATION_ID: '126',
    OAUTH_BROKER_SHARED_SECRET_FILE: '/secret/oauth-broker-shared-secret',
  }, () => postGitHubReviewWithCapture({
    rootDir,
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    reviewerModel: 'codex',
    reviewBody,
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
    passKind: 'first-pass',
    postedAt: '2026-05-29T12:01:00.000Z',
    prepareReviewWrite: async ({ log }) => {
      if (!seen.some((entry) => entry.kind === 'prepare')) {
        log.warn?.('[reviewer-pre-write] self-login probe returned HTTP 401');
      }
      seen.push({ kind: 'prepare', token: process.env.GH_CODEX_REVIEWER_TOKEN });
      return { cleared: 0, listed: 0 };
    },
    tokenMintImpl: legacyMint(async (url) => {
      seen.push({ kind: 'broker', url });
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            access_token: 'ghs_fresh_token',
            provider: 'github-app-codex-reviewer',
            metadata: { app_id: '333', installation_id: '126' },
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
          };
        },
      };
    }),
    execFileImpl: async (_command, args, options = {}) => {
      if (args[0] === 'pr' && args[1] === 'review') {
        seen.push({ kind: 'review-post', token: options.env?.GH_TOKEN });
        if (seen.filter((entry) => entry.kind === 'review-post').length === 1) {
          const err = new Error('gh review failed');
          err.stderr = 'HTTP 401 Unauthorized';
          throw err;
        }
        return { stdout: '', stderr: '' };
      }
      seen.push({ kind: 'capture-api', token: options.env?.GH_CODEX_REVIEWER_TOKEN });
      return {
        stdout: `${JSON.stringify({ id: 950, login: 'lacey-codex-reviewer[bot]', created_at: '2026-05-29T12:00:30.000Z', body: reviewBody })}\n`,
        stderr: '',
      };
    },
  }));

  assert.deepEqual(
    seen.filter((entry) => entry.kind === 'review-post').map((entry) => entry.token),
    ['ghs_stale_token', 'ghs_fresh_token'],
  );
  assert.equal(
    seen.find((entry) => entry.kind === 'capture-api')?.token,
    'ghs_fresh_token',
  );
});

test('reviewer recapture is idempotent and preserves the first stored body', async () => {
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, { passKind: 'rereview', reviewerClass: 'codex' });
  const firstBody = '## Verdict\n\nRequest changes\n\nFirst body';
  const secondBody = '## Verdict\n\nComment only\n\nSecond body';

  await withEnv({ GH_CODEX_REVIEWER_TOKEN: 'token' }, async () => {
    await postGitHubReviewWithCapture({
      rootDir,
      repo: pass.repo,
      prNumber: pass.prNumber,
      attemptNumber: pass.attemptNumber,
      reviewerModel: 'codex',
      reviewBody: firstBody,
      botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
      passKind: 'rereview',
      postedAt: '2026-05-29T12:01:00.000Z',
      execFileImpl: async (_command, args) => (
        args[0] === 'pr'
          ? { stdout: '', stderr: '' }
          : { stdout: `${JSON.stringify({ id: 700, login: 'lacey-codex-reviewer[bot]', created_at: '2026-05-29T12:00:30.000Z', body: firstBody })}\n` }
      ),
    });

    await postGitHubReviewWithCapture({
      rootDir,
      repo: pass.repo,
      prNumber: pass.prNumber,
      attemptNumber: pass.attemptNumber,
      reviewerModel: 'codex',
      reviewBody: secondBody,
      botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
      passKind: 'rereview',
      postedAt: '2026-05-29T12:01:30.000Z',
      execFileImpl: async (_command, args) => (
        args[0] === 'pr'
          ? { stdout: '', stderr: '' }
          : { stdout: `${JSON.stringify({ id: 701, login: 'lacey-codex-reviewer[bot]', created_at: '2026-05-29T12:01:00.000Z', body: secondBody })}\n` }
      ),
    });
  });

  const row = readPass(rootDir, pass);
  assert.equal(row.verdict, 'request-changes');
  assert.equal(row.body_md, firstBody);
  assert.equal(row.gh_comment_id, '700');
});

test('reviewer capture still stores body when gh review-id lookup fails', async () => {
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, { reviewerClass: 'claude' });
  const reviewBody = '## Verdict\n\nRequest changes\n\nNeeds work';
  const log = makeLog();

  await withEnv({ GH_CLAUDE_REVIEWER_TOKEN: 'token' }, () => postGitHubReviewWithCapture({
    rootDir,
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    reviewerModel: 'claude',
    reviewBody,
    botTokenEnv: 'GH_CLAUDE_REVIEWER_TOKEN',
    passKind: 'first-pass',
    postedAt: '2026-05-29T12:01:00.000Z',
    log,
    execFileImpl: async (_command, args) => {
      if (args[0] === 'pr') return { stdout: '', stderr: '' };
      throw new Error('lookup exploded');
    },
  }));

  const row = readPass(rootDir, pass);
  assert.equal(row.body_md, reviewBody);
  assert.equal(row.verdict, 'request-changes');
  assert.equal(row.gh_comment_id, null);
  assert.match(log.warnings.join('\n'), /review-id lookup failed/);
});

test('reviewer lookup paginates through busy PR history and still finds the matching review', async () => {
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, { reviewerClass: 'codex' });
  const reviewBody = '## Verdict\n\nComment only\n\nBuried review';
  const apiArgs = [];
  const noise = Array.from({ length: 105 }, (_, index) => JSON.stringify({
    id: index + 1,
    login: index < 5 ? 'lacey-codex-reviewer[bot]' : 'human-reviewer',
    created_at: `2026-05-29T11:${String(index % 60).padStart(2, '0')}:00.000Z`,
    body: `noise-${index}`,
  })).join('\n');

  await withEnv({ GH_CODEX_REVIEWER_TOKEN: 'token' }, () => postGitHubReviewWithCapture({
    rootDir,
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    reviewerModel: 'codex',
    reviewBody,
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
    passKind: 'first-pass',
    postedAt: '2026-05-29T12:01:00.000Z',
    execFileImpl: async (_command, args) => {
      if (args[0] === 'pr') return { stdout: '', stderr: '' };
      apiArgs.push(args);
      return {
        stdout: `${noise}\n${JSON.stringify({ id: 999, login: 'lacey-codex-reviewer[bot]', created_at: '2026-05-29T12:00:45.000Z', body: reviewBody })}\n`,
      };
    },
  }));

  const row = readPass(rootDir, pass);
  assert.equal(row.gh_comment_id, '999');
  assert.equal(apiArgs[0][0], 'api');
  assert.equal(apiArgs[0][1], `repos/${pass.repo}/pulls/${encodeURIComponent(pass.prNumber)}/reviews`);
  assert.ok(apiArgs[0].includes('--paginate'));
});

test('headed sqlite write failure posts the review but fails the pass for retry', async () => {
  const tempDir = makeRootDir();
  const bogusRoot = path.join(tempDir, 'not-a-dir');
  writeFileSync(bogusRoot, 'x', 'utf8');
  const calls = [];

  await withEnv({ GH_CODEX_REVIEWER_TOKEN: 'token' }, async () => {
    await assert.rejects(
      postGitHubReviewWithCapture({
        rootDir: bogusRoot,
        repo: 'laceyenterprises/adversarial-review',
        prNumber: 42,
        attemptNumber: 1,
        reviewerModel: 'codex',
        reviewerHeadSha: 'reviewed-head-sha',
        reviewBody: '## Verdict\n\nComment only',
        botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
        postedAt: '2026-05-29T12:01:00.000Z',
        execFileImpl: async (command, args) => {
          calls.push([command, ...args]);
          return {
            stdout: JSON.stringify({ id: 509, commit_id: 'reviewed-head-sha' }),
            stderr: '',
          };
        },
      }),
      /ENOTDIR|not a directory|Unable to open database/
    );
  });

  assert.equal(calls.length >= 1, true);
  assert.equal(calls[0][1], 'api');
});

test('reviewer capture absorbs slow GH propagation past the legacy 15s forward bound', async () => {
  // Pre-RBP-02 fix, the candidate window allowed at most +15s past
  // postedAt. On slow runners / GH side delay, the artifact lands well
  // past that, so the match was dropped and gh_comment_id stayed NULL.
  // After the fix, the forward window is 5min so the artifact still
  // matches even when GitHub stamps it ~90s after our post call returns.
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, { passKind: 'first-pass', reviewerClass: 'codex' });
  const reviewBody = '## Verdict\n\nComment only\n\nSlow propagation body';

  await withEnv({ GH_CODEX_REVIEWER_TOKEN: 'token' }, () => postGitHubReviewWithCapture({
    rootDir,
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    reviewerModel: 'codex',
    reviewBody,
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
    passKind: 'first-pass',
    postedAt: '2026-05-29T12:01:00.000Z',
    execFileImpl: async (_command, args) => (
      args[0] === 'pr'
        ? { stdout: '', stderr: '' }
        : { stdout: `${JSON.stringify({ id: 5150, login: 'lacey-codex-reviewer[bot]', created_at: '2026-05-29T12:02:30.000Z', body: reviewBody })}\n` }
    ),
  }));

  const row = readPass(rootDir, pass);
  assert.equal(row.gh_comment_id, '5150');
  assert.equal(row.body_md, reviewBody);
});

test('reviewer capture does NOT fall back to non-exact body matches', async () => {
  // Pre-RBP-02 fix, when no exact body match was in the window the
  // helper picked the newest comment from the same bot. That silently
  // attached the wrong gh_comment_id to the locally-known body. After
  // the fix, no exact match means gh_comment_id stays NULL — better to
  // miss the link than to attach a wrong one.
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, { passKind: 'first-pass', reviewerClass: 'codex' });
  const reviewBody = '## Verdict\n\nComment only\n\nExact body the reviewer posted';
  const unrelatedBody = '## Verdict\n\nRequest changes\n\nAn unrelated earlier comment from the same bot';
  const log = makeLog();

  await withEnv({ GH_CODEX_REVIEWER_TOKEN: 'token' }, () => postGitHubReviewWithCapture({
    rootDir,
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    reviewerModel: 'codex',
    reviewBody,
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
    passKind: 'first-pass',
    postedAt: '2026-05-29T12:01:00.000Z',
    log,
    execFileImpl: async (_command, args) => (
      args[0] === 'pr'
        ? { stdout: '', stderr: '' }
        : { stdout: `${JSON.stringify({ id: 7777, login: 'lacey-codex-reviewer[bot]', created_at: '2026-05-29T12:00:30.000Z', body: unrelatedBody })}\n` }
    ),
  }));

  const row = readPass(rootDir, pass);
  assert.equal(row.body_md, reviewBody);
  assert.equal(row.gh_comment_id, null);
  assert.match(log.warnings.join('\n'), /could not find a recent submitted GitHub review/);
});

test('reviewer capture matches bodies after CRLF→LF normalization', async () => {
  // GitHub may rewrite line endings on stored review bodies. The exact
  // match should still succeed after normalizing CRLF to LF on both
  // sides, instead of silently storing NULL.
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, { passKind: 'first-pass', reviewerClass: 'codex' });
  const localBody = '## Verdict\n\nComment only\n\nLine endings differ';
  const ghBody = localBody.replace(/\n/g, '\r\n');

  await withEnv({ GH_CODEX_REVIEWER_TOKEN: 'token' }, () => postGitHubReviewWithCapture({
    rootDir,
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    reviewerModel: 'codex',
    reviewBody: localBody,
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
    passKind: 'first-pass',
    postedAt: '2026-05-29T12:01:00.000Z',
    execFileImpl: async (_command, args) => (
      args[0] === 'pr'
        ? { stdout: '', stderr: '' }
        : { stdout: `${JSON.stringify({ id: 4242, login: 'lacey-codex-reviewer[bot]', created_at: '2026-05-29T12:00:30.000Z', body: ghBody })}\n` }
    ),
  }));

  const row = readPass(rootDir, pass);
  assert.equal(row.gh_comment_id, '4242');
});

test('reviewer capture routes UPDATE to the actual rereview row (not first-pass)', async () => {
  // Pre-RBP-02 fix, the UPDATE matched pass_kind IN ('first-pass',
  // 'rereview'), so both rows on the same attemptNumber could absorb a
  // capture. After the fix, the caller must pass a single passKind and
  // only that row is updated.
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, { passKind: 'rereview', reviewerClass: 'codex' });
  // Also seed a same-attempt first-pass row that must NOT be updated.
  seedPass(rootDir, {
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    passKind: 'first-pass',
    reviewerClass: 'codex',
    startedAt: '2026-05-29T11:59:00.000Z',
  });
  const reviewBody = '## Verdict\n\nComment only\n\nRereview body';

  await withEnv({ GH_CODEX_REVIEWER_TOKEN: 'token' }, () => postGitHubReviewWithCapture({
    rootDir,
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    reviewerModel: 'codex',
    reviewBody,
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
    passKind: 'rereview',
    postedAt: '2026-05-29T12:01:00.000Z',
    execFileImpl: async (_command, args) => (
      args[0] === 'pr'
        ? { stdout: '', stderr: '' }
        : { stdout: `${JSON.stringify({ id: 9090, login: 'lacey-codex-reviewer[bot]', created_at: '2026-05-29T12:00:30.000Z', body: reviewBody })}\n` }
    ),
  }));

  const rereviewRow = readPass(rootDir, pass);
  assert.equal(rereviewRow.body_md, reviewBody);
  assert.equal(rereviewRow.gh_comment_id, '9090');

  const firstPassRow = readPass(rootDir, {
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    passKind: 'first-pass',
  });
  assert.equal(firstPassRow.body_md, null);
  assert.equal(firstPassRow.gh_comment_id, null);
  assert.equal(firstPassRow.body_captured_at, null);
});

test('remediation lookup omits GH_TOKEN when env has no token (no literal-null)', async () => {
  // child_process coerces non-string env values to strings, so passing
  // `GH_TOKEN: null` makes the subprocess inherit the literal string
  // "null" and `gh` treats that as a token. The fix omits the key when
  // there is no token available.
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, {
    attemptNumber: 2,
    reviewerClass: 'codex',
    reviewerModel: 'codex',
    passKind: 'remediation',
  });
  const body = '## Remediation Worker (codex)\n\nApplied the fix.';
  let observedEnv = null;

  await postRemediationCommentWithCapture({
    rootDir,
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    workerClass: 'codex',
    body,
    postedAt: '2026-05-29T12:01:00.000Z',
    postCommentImpl: async () => ({ posted: true }),
    captureImpl: async (captureRootDir, args) => captureRemediationBodyAfterPost(captureRootDir, {
      ...args,
      execFileImpl: async (_command, _args, options = {}) => {
        observedEnv = options.env || null;
        return {
          stdout: `${JSON.stringify({ id: 909, login: 'lacey-codex-reviewer[bot]', created_at: '2026-05-29T12:00:40.000Z', body })}\n`,
          stderr: '',
        };
      },
      env: {},
    }),
  });

  assert.ok(observedEnv, 'lookup env must be observed');
  assert.equal(Object.prototype.hasOwnProperty.call(observedEnv, 'GH_TOKEN'), false);
});

test('remediation reply capture stores body and leaves verdict NULL', async () => {
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, {
    attemptNumber: 2,
    reviewerClass: 'codex',
    reviewerModel: 'codex',
    passKind: 'remediation',
  });
  const body = '## Remediation Worker (codex)\n\nApplied the fix.';

  await postRemediationCommentWithCapture({
    rootDir,
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    workerClass: 'codex',
    body,
    postedAt: '2026-05-29T12:01:00.000Z',
    postCommentImpl: async () => ({ posted: true }),
    captureImpl: async (captureRootDir, args) => captureRemediationBodyAfterPost(captureRootDir, {
      ...args,
      execFileImpl: async () => ({
        stdout: `${JSON.stringify({ id: 808, login: 'lacey-codex-reviewer[bot]', created_at: '2026-05-29T12:00:40.000Z', body })}\n`,
        stderr: '',
      }),
      env: { GH_TOKEN: 'token' },
    }),
  });

  const row = readPass(rootDir, pass);
  assert.equal(row.verdict, null);
  assert.equal(row.body_md, body);
  assert.equal(row.gh_comment_id, '808');
  assert.ok(row.body_captured_at);
});

test('remediation reply capture accepts legacy PAT-backed reviewer login aliases', async () => {
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, {
    attemptNumber: 2,
    reviewerClass: 'codex',
    reviewerModel: 'codex',
    passKind: 'remediation',
  });
  const body = '## Remediation Worker (codex)\n\nApplied the fix.';

  await postRemediationCommentWithCapture({
    rootDir,
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    workerClass: 'codex',
    body,
    postedAt: '2026-05-29T12:01:00.000Z',
    postCommentImpl: async () => ({ posted: true }),
    captureImpl: async (captureRootDir, args) => captureRemediationBodyAfterPost(captureRootDir, {
      ...args,
      execFileImpl: async () => ({
        stdout: `${JSON.stringify({ id: 809, login: 'codex-reviewer-lacey', created_at: '2026-05-29T12:00:40.000Z', body })}\n`,
        stderr: '',
      }),
      env: { GH_TOKEN: 'token' },
    }),
  });

  const row = readPass(rootDir, pass);
  assert.equal(row.body_md, body);
  assert.equal(row.gh_comment_id, '809');
});

test('lookup forces gh api -X GET so per_page does not flip method to POST', async () => {
  // Regression for 2026-05-30: `gh api -f per_page=100` (no -X GET) treats
  // per_page as a JSON body field, switches to method=POST, and the comments
  // endpoint returns HTTP 422 ("body wasn't supplied"). Every gh_comment_id
  // was NULL across the entire reviewer_passes table until this fix landed.
  // Lock in the -X GET arg so it cannot regress silently.
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, {
    attemptNumber: 2,
    reviewerClass: 'codex',
    reviewerModel: 'codex',
    passKind: 'remediation',
  });
  const body = '## Remediation Worker (codex)\n\nApplied the fix.';
  let capturedArgs = null;

  await captureRemediationBodyAfterPost(rootDir, {
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    workerClass: 'codex',
    body,
    postedAt: '2026-05-29T12:01:00.000Z',
    execFileImpl: async (_command, args) => {
      capturedArgs = args;
      return {
        stdout: `${JSON.stringify({ id: 909, login: 'lacey-codex-reviewer[bot]', created_at: '2026-05-29T12:00:40.000Z', body })}\n`,
        stderr: '',
      };
    },
    env: { GH_TOKEN: 'token' },
  });

  assert.ok(capturedArgs, 'execFileImpl must be invoked');
  const xFlagIndex = capturedArgs.indexOf('-X');
  assert.ok(xFlagIndex >= 0, `expected -X flag in gh api args, got ${JSON.stringify(capturedArgs)}`);
  assert.equal(capturedArgs[xFlagIndex + 1], 'GET', '-X must be immediately followed by GET');
});

test('reviewer capture with attempt=M leaves a same-passKind row at attempt=N untouched', async () => {
  // Regression guard for RBP-02 blocking issue: when the row was created
  // at one attempt number (reviewDbAttemptNumber) but the capture call
  // arrives with a different attempt number (reviewAttemptNumber), the
  // UPDATE must NOT silently stamp the wrong row. With the fix, the seeded
  // row at attempt=N must stay untouched and a 0-row warn must surface.
  const rootDir = makeRootDir();
  const seeded = seedPass(rootDir, {
    attemptNumber: 1,
    passKind: 'first-pass',
    reviewerClass: 'codex',
  });
  const reviewBody = '## Verdict\n\nComment only\n\nWrong attempt body';
  const log = makeLog();

  await withEnv({ GH_CODEX_REVIEWER_TOKEN: 'token' }, () => postGitHubReviewWithCapture({
    rootDir,
    repo: seeded.repo,
    prNumber: seeded.prNumber,
    attemptNumber: 2,
    reviewerModel: 'codex',
    reviewBody,
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
    passKind: 'first-pass',
    postedAt: '2026-05-29T12:01:00.000Z',
    log,
    execFileImpl: async (_command, args) => (
      args[0] === 'pr'
        ? { stdout: '', stderr: '' }
        : { stdout: `${JSON.stringify({ id: 6001, login: 'lacey-codex-reviewer[bot]', created_at: '2026-05-29T12:00:30.000Z', body: reviewBody })}\n` }
    ),
  }));

  const seededRow = readPass(rootDir, seeded);
  assert.equal(seededRow.body_md, null);
  assert.equal(seededRow.gh_comment_id, null);
  assert.equal(seededRow.body_captured_at, null);
  assert.match(log.warnings.join('\n'), /capture matched 0 rows/);
});

test('reviewer capture with wrong passKind does not touch a same-attempt row', async () => {
  // Regression guard: when the capture passes pass_kind='rereview' but the
  // only existing row at that attempt number is pass_kind='first-pass',
  // the UPDATE must match zero rows — not silently absorb the first-pass row.
  const rootDir = makeRootDir();
  const seeded = seedPass(rootDir, {
    attemptNumber: 1,
    passKind: 'first-pass',
    reviewerClass: 'codex',
  });
  const reviewBody = '## Verdict\n\nComment only\n\nWrong passKind body';
  const log = makeLog();

  await withEnv({ GH_CODEX_REVIEWER_TOKEN: 'token' }, () => postGitHubReviewWithCapture({
    rootDir,
    repo: seeded.repo,
    prNumber: seeded.prNumber,
    attemptNumber: seeded.attemptNumber,
    reviewerModel: 'codex',
    reviewBody,
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
    passKind: 'rereview',
    postedAt: '2026-05-29T12:01:00.000Z',
    log,
    execFileImpl: async (_command, args) => (
      args[0] === 'pr'
        ? { stdout: '', stderr: '' }
        : { stdout: `${JSON.stringify({ id: 6002, login: 'lacey-codex-reviewer[bot]', created_at: '2026-05-29T12:00:30.000Z', body: reviewBody })}\n` }
    ),
  }));

  const seededRow = readPass(rootDir, seeded);
  assert.equal(seededRow.body_md, null);
  assert.equal(seededRow.gh_comment_id, null);
  assert.match(log.warnings.join('\n'), /capture matched 0 rows/);
});

test('reviewer capture coerces unknown verdict to NULL so the CHECK does not abort', async () => {
  // normalizeReviewVerdict returns 'unknown' for off-script verdicts; the
  // reviewer_passes.verdict CHECK only allows {approved, comment-only,
  // request-changes, dismissed, NULL}. Pre-fix, 'unknown' aborted the
  // UPDATE and the body was lost. Post-fix, the call site coerces
  // 'unknown' → NULL so the body still lands.
  const rootDir = makeRootDir();
  const pass = seedPass(rootDir, { passKind: 'first-pass', reviewerClass: 'codex' });
  // "Deferred" doesn't start with any canonical prefix, so
  // normalizeReviewVerdict returns 'unknown'.
  const reviewBody = '## Verdict\n\nDeferred\n\nBody text';

  await withEnv({ GH_CODEX_REVIEWER_TOKEN: 'token' }, () => postGitHubReviewWithCapture({
    rootDir,
    repo: pass.repo,
    prNumber: pass.prNumber,
    attemptNumber: pass.attemptNumber,
    reviewerModel: 'codex',
    reviewBody,
    botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN',
    passKind: 'first-pass',
    postedAt: '2026-05-29T12:01:00.000Z',
    execFileImpl: async (_command, args) => (
      args[0] === 'pr'
        ? { stdout: '', stderr: '' }
        : { stdout: `${JSON.stringify({ id: 6003, login: 'lacey-codex-reviewer[bot]', created_at: '2026-05-29T12:00:30.000Z', body: reviewBody })}\n` }
    ),
  }));

  const row = readPass(rootDir, pass);
  assert.equal(row.verdict, null);
  assert.equal(row.body_md, reviewBody);
  assert.equal(row.gh_comment_id, '6003');
  assert.ok(row.body_captured_at);
});


test('posted-body capture preserves a single-review decision independently of telemetry', async () => {
  const rootDir = makeRootDir();
  const head = 'b'.repeat(40);
  const pass = seedPass(rootDir, { headSha: head });
  const singleReview = { applied: true, basis: 'small-change', stats: { files: 1 } };
  await captureReviewerBodyAfterPost(rootDir, {
    ...pass, reviewerModel: 'codex', reviewerHeadSha: head,
    reviewBody: '## Verdict\nComment only', verdict: 'comment-only', singleReview,
    requireGitHubArtifact: true, knownGitHubArtifact: { id: 123, commitId: head },
  });
  const row = readPass(rootDir, pass);
  assert.deepEqual(JSON.parse(row.metadata_json).singleReview, singleReview);
  assert.equal(row.gh_comment_id, '123');
});
