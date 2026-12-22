import test from 'node:test';
import { ensureReviewStateSchema, openReviewStateDb } from '../src/review-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  claimNextFollowUpJob,
  createFollowUpJob,
  markFollowUpJobCompleted,
  markFollowUpJobSpawned,
} from '../src/follow-up-jobs.mjs';
import {
  BRANCH_NOT_PROTECTED_STDERR,
  BRANCH_NOT_PROTECTED_STDOUT,
  GITHUB_PLAN_UNAVAILABLE_STDERR,
  runHammerProtectionFetch,
} from './helpers/hammer-protection-fetch.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const AMA_CHECK = join(REPO_ROOT, 'bin', 'ama-check.mjs');
const HEAD_SHA = 'abc12345abc12345abc12345abc12345abc12345';
const HAM_SHA = 'def67890def67890def67890def67890def67890';
const REBASED_SHA = 'fedcba98fedcba98fedcba98fedcba98fedcba98';
const REPO = 'acme/myrepo';
const CODEX_REVIEWER = { login: 'codex-reviewer-lacey' };
const CLAUDE_REVIEWER = { login: 'claude-reviewer-lacey' };
const AUTHORITATIVE_REVIEWER = CODEX_REVIEWER;

const SETTLED_COMMENT_BODY = [
  '## Summary',
  'Looks good.',
  '',
  '## Blocking Issues',
  '- None.',
  '',
  '## Non-blocking Issues',
  '- None.',
  '',
  '## Verdict',
  'Comment only',
].join('\n');

const BLOCKING_COMMENT_BODY = [
  '## Summary',
  'Needs work.',
  '',
  '## Blocking Issues',
  '- **Auth path not threaded.** Pass the effective auth source into the profile.',
  '',
  '## Verdict',
  'Request changes',
].join('\n');

function hamTerminalEvidence({
  headSha = HAM_SHA,
  parentSha = HEAD_SHA,
  workerClass = 'hammer',
  closedBy = 'hammer (adversarial-pipe-mode)',
  remediatedFindings = '2 addressed (1 blocking, 1 non-blocking)',
  commitAuthor = 'hammer-worker',
  auditAuthor = 'hammer-worker',
  changedFiles = ['src/auth.js'],
  auditBody = 'HAM audit: addressed Auth path not threaded in src/auth.js and README note is stale in README.md. Doc-currency: not applicable for changed files src/auth.js.',
  docCurrency = {
    status: 'not_applicable',
    changedFiles: ['src/auth.js'],
  },
  audit = true,
} = {}) {
  if (!auditBody.includes('HAM-Validated-Head:')) auditBody += `\nHAM-Base-Head: ${HEAD_SHA}\nHAM-Validated-Head: ${HAM_SHA}`;
  return {
    active: true,
    ticket: 'HAM',
    commit: {
      sha: headSha,
      parentSha,
      trailers: {
        'Worker-Class': workerClass,
        'Worker-Ticket': 'HAM',
        'Closed-By': closedBy,
        'Remediated-Findings': remediatedFindings,
      },
      author: commitAuthor,
      files: changedFiles,
    },
    auditComment: audit
      ? {
          body: auditBody,
          author: auditAuthor,
          docCurrency,
          findings: [
            { title: 'Auth path not threaded', blocking: true, file: 'src/auth.js', addressed: true },
            { title: 'README note is stale', blocking: false, file: 'README.md', addressed: true },
          ],
        }
      : null,
  };
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function loadJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function writeFixtureFiles(tmp, { protectionBody = '{}', prPatch = {}, reviews = null} = {}) {
  const paths = {
    pr: join(tmp, 'pr.json'),
    reviews: join(tmp, 'reviews.json'),
    protection: join(tmp, 'protection.json'),
    timeline: join(tmp, 'timeline.json'),
  };
  writeJson(paths.pr, {
    number: 1234,
    headRefOid: HEAD_SHA,
    state: 'OPEN',
    isDraft: false,
    mergeStateStatus: 'MERGEABLE',
    labels: ['operator-approved'],
    statusCheckRollup: [
      { __typename: 'CheckRun', name: 'lint', conclusion: 'SUCCESS' },
    ],
    author: { login: 'codex-worker-bot' },
    baseRefName: 'main',
    ...prPatch,
  });
  writeJson(paths.reviews, {
    reviews: reviews || [
      {
        state: 'COMMENTED',
        body: SETTLED_COMMENT_BODY,
        author: AUTHORITATIVE_REVIEWER,
        submittedAt: '2026-06-13T12:00:00Z',
        commit: { oid: HEAD_SHA },
      },
    ],
  });
  writeFileSync(paths.protection, protectionBody);
  writeJson(paths.timeline, [
    {
      event: 'labeled',
      label: { name: 'operator-approved' },
      commit_id: HEAD_SHA,
      actor: { login: 'paul-the-operator' },
      node_id: 'LE_operator_approved',
      created_at: '2026-06-13T12:01:00Z',
    },
  ]);
  return paths;
}

function hamCommitFixture({
  headSha = HAM_SHA,
  parentSha = HEAD_SHA,
  workerClass = 'hammer',
  closedBy = 'hammer (adversarial-pipe-mode)',
  remediatedFindings = '2 addressed (1 blocking, 1 non-blocking)',
  author = 'hammer-worker',
  changedFiles = ['src/auth.js'],
} = {}) {
  const identity = author === null ? null : { login: author };
  return {
    sha: headSha,
    parents: [{ sha: parentSha }],
    author: identity,
    committer: identity,
    files: changedFiles.map((filename) => ({ filename })),
    commit: {
      message: [
        'HAM remediate final adversarial findings',
        '',
        `Worker-Class: ${workerClass}`,
        '',
        'Worker-Ticket: HAM',
        '',
        `Reviewed-Head: ${parentSha}`,
        '',
        `Closed-By: ${closedBy}`,
        '',
        `Remediated-Findings: ${remediatedFindings}`,
      ].join('\n'),
    },
  };
}

function writeConfig(tmp, { branchProtectionRequired, strictNonBlockingRemediation = true }) {
  const configPath = join(tmp, 'global.yaml');
  writeFileSync(configPath, `\
version: 1
roles:
  adversarial:
    merge_authority:
      enabled: true
      strict_non_blocking_remediation: ${strictNonBlockingRemediation ? 'true' : 'false'}
      eligibility:
        risk_classes: ["low"]
      branch_protection:
        required: ${branchProtectionRequired ? 'true' : 'false'}
`);
  return configPath;
}

function writeCompletedLedgerJob(rootDir, { currentRound, maxRounds }) {
  createFollowUpJob({ branch: 'fixture/remediation',
    rootDir,
    repo: REPO,
    prNumber: 1234,
    reviewerModel: 'claude',
    reviewBody: '## Summary\nPlaceholder.\n\n## Verdict\nRequest changes',
    reviewPostedAt: '2026-06-13T11:00:00.000Z',
    critical: false,
    riskClass: 'low',
    priorCompletedRounds: currentRound - 1,
    maxRemediationRounds: maxRounds,
  });
  const claimed = claimNextFollowUpJob({
    rootDir,
    claimedAt: '2026-06-13T11:01:00.000Z',
  });
  const spawned = markFollowUpJobSpawned({
    jobPath: claimed.jobPath,
    spawnedAt: '2026-06-13T11:01:30.000Z',
    worker: {
      processId: 8123,
      state: 'spawned',
      workspaceDir: 'workspace',
      outputPath: 'workspace/.adversarial-follow-up/codex-last-message.md',
      logPath: 'workspace/.adversarial-follow-up/codex-worker.log',
      promptPath: 'workspace/.adversarial-follow-up/prompt.md',
    },
  });
  markFollowUpJobCompleted({
    rootDir,
    jobPath: spawned.jobPath,
    finishedAt: '2026-06-13T11:02:00.000Z',
    completionPreview: 'fixture round',
    remediationWorker: {
      ...spawned.job.remediationWorker,
      state: 'completed',
    },
    reReview: {
      requested: true,
      status: 'pending',
      reason: 'fixture',
      triggered: true,
      outcomeReason: null,
    },
  });
}

function runAmaCheck(tmp, {
  branchProtectionRequired,
  protectionBody,
  prPatch,
  reviews,
  reviewer = 'codex',
  riskClass = 'low',
  strictNonBlockingRemediation = true,
  timeline = null,
  hamTerminalRemediation = null,
  publishedCommit = null,
  rebaseAssessment = null,
  reviewCycleExhausted = null,
  tenureReview = false,
  rootDir = null,
  configExtra = '',
  preload = null,
  env = {},
}) {
  const paths = writeFixtureFiles(tmp, { protectionBody, prPatch, reviews });
  if (timeline !== null) writeJson(paths.timeline, timeline);
  const configPath = writeConfig(tmp, { branchProtectionRequired, strictNonBlockingRemediation });
  if (configExtra) writeFileSync(configPath, configExtra, { flag: 'a' });
  const extraArgs = [];
  if (tenureReview) extraArgs.push('--tenure-review');
  if (hamTerminalRemediation) {
    paths.hamTerminalRemediation = join(tmp, 'ham-terminal-remediation.json');
    paths.hamCommit = join(tmp, 'ham-commit.json');
    writeJson(paths.hamTerminalRemediation, hamTerminalRemediation);
    writeJson(paths.hamCommit, publishedCommit || hamCommitFixture({
      headSha: HAM_SHA,
      parentSha: HEAD_SHA,
      workerClass: hamTerminalRemediation?.commit?.trailers?.['Worker-Class'] || 'hammer',
      closedBy: hamTerminalRemediation?.commit?.trailers?.['Closed-By'] || 'hammer (adversarial-pipe-mode)',
      remediatedFindings:
        hamTerminalRemediation?.commit?.trailers?.['Remediated-Findings']
        || '2 addressed (1 blocking, 1 non-blocking)',
      author: Object.prototype.hasOwnProperty.call(hamTerminalRemediation?.commit || {}, 'author')
        ? hamTerminalRemediation.commit.author
        : 'hammer-worker',
      changedFiles: Array.isArray(hamTerminalRemediation?.commit?.files)
        ? hamTerminalRemediation.commit.files
        : ['src/auth.js'],
    }));
    const timeline = loadJson(paths.timeline);
    if (hamTerminalRemediation?.auditComment?.body) {
      timeline.push({
        event: 'commented',
        body: hamTerminalRemediation.auditComment.body,
        user: { login: hamTerminalRemediation.auditComment.author || 'hammer-worker' },
        created_at: '2026-06-13T12:30:00Z',
      });
      writeJson(paths.timeline, timeline);
    }
    paths.hamRange = join(tmp, 'ham-range.json');
    writeJson(paths.hamRange, { verified: true, reviewedHead: HEAD_SHA, currentHead: HAM_SHA,
      baseSha: HEAD_SHA, commits: [HAM_SHA] });
    extraArgs.push('--ham-range', paths.hamRange);
    extraArgs.push(
      '--ham-terminal-remediation',
      paths.hamTerminalRemediation,
      '--ham-commit',
      paths.hamCommit,
    );
  }
  if (rebaseAssessment) {
    paths.rebaseAssessment = join(tmp, 'rebase-assessment.json');
    writeJson(paths.rebaseAssessment, rebaseAssessment);
    extraArgs.push('--rebase-assessment', paths.rebaseAssessment);
  }
  if (reviewCycleExhausted !== null) {
    extraArgs.push('--review-cycle-exhausted', reviewCycleExhausted ? 'true' : 'false');
  }
  return spawnSync(
    process.execPath,
    [
      ...(preload ? ['--import', preload] : []),
      AMA_CHECK,
      '--pr', paths.pr,
      '--reviews', paths.reviews,
      '--protection', paths.protection,
      '--timeline', paths.timeline,
      '--reviewed-sha', HEAD_SHA,
      '--reviewer', reviewer,
      '--risk-class', riskClass,
      '--repo', REPO,
      '--root-dir', rootDir || tmp,
      ...extraArgs,
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        ...env,
        AGENT_OS_CONFIG_PATH: configPath,
      },
    },
  );
}

test('ama-check normalizes mergeable=MERGEABLE plus mergeStateStatus=CLEAN as mergeable', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-clean-mergeable-'));
  try {
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: false,
      protectionBody: '{ "branchProtectionUnavailable": true, "reason": "github_plan" }\n',
      prPatch: {
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
      },
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.eligible, true, JSON.stringify(verdict, null, 2));
    assert.equal(verdict.trace.mergeability.mergeableState, 'MERGEABLE');
    assert.ok(!verdict.reasons.includes('pr-not-mergeable'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check refuses an offline fleet stop and becomes eligible after resume', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-fleet-stop-'));
  try {
    const directory = join(tmp, 'control', 'halt');
    mkdirSync(directory, { recursive: true });
    const options = { branchProtectionRequired: false,
      protectionBody: '{ "branchProtectionUnavailable": true, "reason": "github_plan" }\n',
      env: { HQ_ROOT: tmp, ALERT_TO: '',
        ADVERSARIAL_ALERT_DELIVERY_ROOT: join(tmp, 'alerts'),
        AGENT_OS_ALERT_DELIVERY_SCRIPT: '' } };
    for (const [latch, reason] of [['active.json', 'fleet-stop-active'], ['merge-kill.json', 'fleet-stop-merge-kill']]) {
      writeFileSync(join(directory, latch), 'invalid JSON', { mode: 0o600 });
      const stopped = runAmaCheck(tmp, options);
      assert.equal(stopped.status, 0, stopped.stderr);
      const verdict = JSON.parse(stopped.stdout);
      assert.equal(verdict.eligible, false);
      assert.deepEqual(verdict.reasons.filter(value => value.startsWith('fleet-stop-')), [reason]);
      rmSync(join(directory, latch));
      const resumed = runAmaCheck(tmp, options);
      assert.equal(resumed.status, 0, resumed.stderr);
      assert.equal(JSON.parse(resumed.stdout).eligible, true, resumed.stdout);
    }
    rmSync(directory, { recursive: true });
    writeFileSync(directory, 'not a directory');
    const unreadable = runAmaCheck(tmp, options);
    assert.equal(unreadable.status, 0, unreadable.stderr);
    assert.ok(JSON.parse(unreadable.stdout).reasons.includes('fleet-stop-unreadable'));
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('ama-check retains the stale review refusal after a content-equivalent rebase', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-rebased-coverage-'));
  try {
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: false,
      protectionBody: '{ "branchProtectionUnavailable": true, "reason": "github_plan" }\n',
      prPatch: {
        headRefOid: REBASED_SHA,
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        labels: [],
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'lint', conclusion: 'SUCCESS' },
        ],
      },
      rebaseAssessment: {
        action: 'merge',
        evidence: 'content_equivalent_rebased_head',
        reviewedHead: HEAD_SHA,
        currentHead: REBASED_SHA,
        contentEquivalence: {
          equivalent: true,
          reviewedCount: 2,
          rebasedCount: 2,
          dropped: [],
          added: [],
        },
      },
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.eligible, false, JSON.stringify(verdict, null, 2));
    assert.equal(verdict.trace.headMatch.reviewed, HEAD_SHA);
    assert.equal(verdict.trace.headMatch.current, REBASED_SHA);
    assert.ok(verdict.reasons.includes('stale-review-head'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check rejects incomplete content-equivalent rebase assessments', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-rebased-coverage-incomplete-'));
  try {
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: false,
      protectionBody: '{ "branchProtectionUnavailable": true, "reason": "github_plan" }\n',
      prPatch: {
        headRefOid: REBASED_SHA,
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        labels: [],
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'lint', conclusion: 'SUCCESS' },
        ],
      },
      rebaseAssessment: {
        action: 'merge',
        evidence: 'content_equivalent_rebased_head',
        contentEquivalence: {
          equivalent: true,
          reviewedCount: 2,
          rebasedCount: 2,
          dropped: [],
          added: [],
        },
      },
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.eligible, false, JSON.stringify(verdict, null, 2));
    assert.ok(verdict.reasons.includes('stale-review-head'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check rejects empty patch-id content-equivalent rebase assessments', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-rebased-coverage-empty-'));
  try {
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: false,
      protectionBody: '{ "branchProtectionUnavailable": true, "reason": "github_plan" }\n',
      prPatch: {
        headRefOid: REBASED_SHA,
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        labels: [],
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'lint', conclusion: 'SUCCESS' },
        ],
      },
      rebaseAssessment: {
        action: 'merge',
        evidence: 'content_equivalent_rebased_head',
        reviewedHead: HEAD_SHA,
        currentHead: REBASED_SHA,
        contentEquivalence: {
          equivalent: true,
          reviewedCount: 0,
          rebasedCount: 0,
          dropped: [],
          added: [],
        },
      },
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.eligible, false, JSON.stringify(verdict, null, 2));
    assert.ok(verdict.reasons.includes('stale-review-head'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check does not let mergeStateStatus=CLEAN override mergeable=CONFLICTING', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-conflicting-clean-'));
  try {
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: false,
      protectionBody: '{ "branchProtectionUnavailable": true, "reason": "github_plan" }\n',
      prPatch: {
        mergeable: 'CONFLICTING',
        mergeStateStatus: 'CLEAN',
      },
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.eligible, false);
    assert.equal(verdict.trace.mergeability.mergeableState, 'CONFLICTING');
    assert.ok(verdict.reasons.includes('pr-not-mergeable'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('HAMLATEAUDIT-01: ama-check refuses an old-head terminal audit after a new exact-head finding', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-late-review-'));
  try {
    const reviews = [{ state: 'COMMENTED', body: SETTLED_COMMENT_BODY,
      author: AUTHORITATIVE_REVIEWER, submittedAt: '2026-06-13T12:00:00Z',
      commit: { oid: HEAD_SHA } }];
    const input = { branchProtectionRequired: false,
      protectionBody: '{}', prPatch: { headRefOid: HAM_SHA, labels: [] },
      hamTerminalRemediation: hamTerminalEvidence(), reviews };
    const before = runAmaCheck(tmp, input);
    assert.equal(before.status, 0, before.stderr);
    assert.ok(JSON.parse(before.stdout).reasons.includes('stale-review-head'), before.stdout);
    reviews.push({ ...reviews[0], commit: { oid: HAM_SHA }, submittedAt: '2026-06-13T12:32:13Z',
      body: SETTLED_COMMENT_BODY.replace('## Non-blocking Issues\n- None.',
        '## Non-blocking Issues\n- **Eyebrow color changed.** Restore original color.') });
    const after = runAmaCheck(tmp, input);
    assert.equal(after.status, 0, after.stderr);
    const verdict = JSON.parse(after.stdout);
    assert.equal(verdict.eligible, false);
    assert.ok(verdict.reasons.includes('review-changed-since-validation'), after.stdout);
    assert.equal(verdict.trace.hamTerminalRemediation.ok, false);
    assert.equal(verdict.trace.verdict.nonBlockingFindings.count, 1,
      'latest applicable exact-head review must also supply the standing findings');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check resolves public HAM recovery from durable cap, configured publisher and private opener', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-public-resume-'));
  try {
    const db = openReviewStateDb(tmp);
    ensureReviewStateSchema(db);
    db.prepare(`INSERT INTO reviewed_prs (repo, pr_number, reviewed_at, reviewer, pr_state, revision_ref,
      review_status, failure_message) VALUES (?, 1234, ?, 'codex', 'open', ?, 'failed', '[review-cycle-cap] fixture')`)
      .run(REPO, '2026-06-13T12:00:00Z', HEAD_SHA);
    db.close();
    const denylist = join(tmp, 'denylist');
    writeFileSync(denylist, 'fixture only\n');
    const branch = 'work-public-fixture';
    const publisher = 'fixture-publisher[bot]';
    const dispatchClient = new URL('../src/dispatch-read-client.mjs', import.meta.url).href;
    const preload = join(tmp, 'private-receipt.mjs');
    writeFileSync(preload, `
import assert from 'node:assert/strict';
import { dispatchReadTransport } from ${JSON.stringify(dispatchClient)};
dispatchReadTransport.lookup = async selector => {
  const envelope = { schema_version: 1, status: 'found', complete: true };
  if (selector.observation === 'provenance') {
    assert.equal(selector.repo, ${JSON.stringify(REPO)});
    assert.equal(selector.pr_number, 1234);
    return { ...envelope, observation: 'provenance', mutation_authority: false,
      scope_complete: false, next_offset: null, items: [{ launch_request_id: 'lrq_opener',
        repo: selector.repo, pr_number: 1234, branch: ${JSON.stringify(branch)} }] };
  }
  assert.deepEqual(selector, { launch_request_ids: ['lrq_opener'] });
  return { ...envelope, roots: ['lrq_opener'], retry_edges: [],
    items: [{ launch_request_id: 'lrq_opener', target_repo: ${JSON.stringify(REPO)},
      ticket_ref: 'PR-OPENER-FIXTURE', ticket_identity: { version: 1, state: 'present' } }] };
};
`);
    const auditBody = [
      `HAM-Terminal-Remediation-Head: ${HAM_SHA}`,
      `HAM-Base-Head: ${HEAD_SHA}`,
      `HAM-Validated-Head: ${HAM_SHA}`,
      'Remediated-Findings: 0 addressed (0 blocking, 0 non-blocking)',
      'Closed-By: hammer (adversarial-pipe-mode)',
    ].join('\n');
    const options = {
      branchProtectionRequired: true,
      protectionBody: '{ "required_status_checks": { "contexts": ["agent-os/adversarial-gate"] } }',
      prPatch: { headRefOid: HAM_SHA, headRefName: branch, labels: [] },
      hamTerminalRemediation: hamTerminalEvidence({ auditBody }),
      publishedCommit: { ...hamCommitFixture({ author: publisher }), commit: { message: 'Repair branch' } },
      preload,
      configExtra: `
worker_pool:
  public_hygiene:
    repos: ["${REPO}"]
    denylist_path: ${JSON.stringify(denylist)}
    identities:
      hammer:
        name: Fixture publisher
        email: "123+${publisher}@users.noreply.github.com"
`,
    };
    const recovered = runAmaCheck(tmp, options);
    assert.equal(recovered.status, 0, recovered.stderr);
    assert.deepEqual(JSON.parse(recovered.stdout).reasons, [], recovered.stdout);
    assert.doesNotMatch(recovered.stdout, /PR-OPENER-FIXTURE/);

    const refused = runAmaCheck(tmp, { ...options, reviews: [{
      state: 'COMMENTED', body: SETTLED_COMMENT_BODY, author: AUTHORITATIVE_REVIEWER,
      submittedAt: '2026-06-13T12:00:00Z', commit: { oid: HEAD_SHA },
    }, {
      state: 'CHANGES_REQUESTED', body: BLOCKING_COMMENT_BODY, author: CLAUDE_REVIEWER,
      submittedAt: '2026-06-13T12:01:00Z', commit: { oid: HAM_SHA },
    }] });
    assert.equal(refused.status, 0, refused.stderr);
    assert.ok(JSON.parse(refused.stdout).reasons.includes('stale-review-head'), refused.stdout);

    const sameSecond = { submittedAt: '2026-06-13T12:01:00Z', commit: { oid: HAM_SHA }, author: CLAUDE_REVIEWER };
    const blocking = { ...sameSecond, state: 'CHANGES_REQUESTED', body: BLOCKING_COMMENT_BODY };
    const settled = { ...sameSecond, state: 'COMMENTED', body: SETTLED_COMMENT_BODY };
    for (const tied of [[blocking, settled], [settled, blocking]]) {
      const result = runAmaCheck(tmp, { ...options, reviews: [{
        state: 'COMMENTED', body: SETTLED_COMMENT_BODY, author: AUTHORITATIVE_REVIEWER,
        submittedAt: '2026-06-13T12:00:00Z', commit: { oid: HEAD_SHA },
      }, ...tied] });
      assert.equal(result.status, 0, result.stderr);
      assert.ok(JSON.parse(result.stdout).reasons.includes('stale-review-head'), result.stdout);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check validates HAM terminal remediation only with HAM head provenance and audit evidence', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-ham-terminal-'));
  try {
    const rootDir = join(tmp, 'root');
    writeCompletedLedgerJob(rootDir, { currentRound: 2, maxRounds: 2 });
    const protectionBody = '{ "required_status_checks": { "contexts": ["agent-os/adversarial-gate"] } }\n';
    const reviews = [
      {
        state: 'CHANGES_REQUESTED',
        body: BLOCKING_COMMENT_BODY,
        author: AUTHORITATIVE_REVIEWER,
        submittedAt: '2026-06-13T12:00:00Z',
        commit: { oid: HEAD_SHA },
      },
    ];
    const passingArgs = {
      branchProtectionRequired: true,
      protectionBody,
      prPatch: {
        headRefOid: HAM_SHA,
        labels: [],
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'agent-os/adversarial-gate', conclusion: 'SUCCESS' },
          { __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' },
        ],
      },
      reviews,
      hamTerminalRemediation: hamTerminalEvidence(),
      reviewCycleExhausted: true,
      rootDir,
    };
    const passing = runAmaCheck(tmp, passingArgs);
    assert.equal(passing.status, 0, passing.stderr);
    const passingVerdict = JSON.parse(passing.stdout);
    assert.deepEqual(passingVerdict.reasons, ['stale-review-head']);
    const tenured = runAmaCheck(tmp, { ...passingArgs, tenureReview: true });
    assert.equal(tenured.status, 0, tenured.stderr);
    const tenureVerdict = JSON.parse(tenured.stdout);
    assert.equal(tenureVerdict.eligible, false);
    assert.ok(tenureVerdict.reasons.includes('tenure-independent-review-required'));
    assert.equal(
      passingVerdict.trace.hamTerminalRemediation.marker,
      'ham_terminal_remediation_validated',
    );
    assert.equal(passingVerdict.trace.hamTerminalRemediation.auditComment.author, 'hammer-worker');
    assert.deepEqual(passingVerdict.trace.hamTerminalRemediation.verifiedCommit.changedFiles, ['src/auth.js']);

    const abbreviatedClaim = runAmaCheck(tmp, {
      branchProtectionRequired: true,
      protectionBody,
      prPatch: {
        headRefOid: HAM_SHA,
        labels: [],
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'agent-os/adversarial-gate', conclusion: 'SUCCESS' },
          { __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' },
        ],
      },
      reviews,
      hamTerminalRemediation: hamTerminalEvidence({
        headSha: HAM_SHA.slice(0, 12),
        parentSha: HEAD_SHA.slice(0, 12),
      }),
      reviewCycleExhausted: true,
      rootDir,
    });
    assert.equal(abbreviatedClaim.status, 0, abbreviatedClaim.stderr);
    const abbreviatedVerdict = JSON.parse(abbreviatedClaim.stdout);
    assert.deepEqual(abbreviatedVerdict.reasons, ['stale-review-head']);
    assert.equal(abbreviatedVerdict.trace.hamTerminalRemediation.ok, true);

    const dedicatedHammerUserToken = runAmaCheck(tmp, {
      branchProtectionRequired: true,
      protectionBody,
      prPatch: {
        headRefOid: HAM_SHA,
        labels: [],
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'agent-os/adversarial-gate', conclusion: 'SUCCESS' },
          { __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' },
        ],
      },
      reviews,
      hamTerminalRemediation: hamTerminalEvidence({ auditAuthor: 'hammer-lacey' }),
      reviewCycleExhausted: true,
      rootDir,
    });
    assert.equal(dedicatedHammerUserToken.status, 0, dedicatedHammerUserToken.stderr);
    const dedicatedHammerUserTokenVerdict = JSON.parse(dedicatedHammerUserToken.stdout);
    assert.deepEqual(dedicatedHammerUserTokenVerdict.reasons, ['stale-review-head']);
    assert.equal(dedicatedHammerUserTokenVerdict.trace.hamTerminalRemediation.ok, true);

    const laterNonHam = runAmaCheck(tmp, {
      branchProtectionRequired: true,
      protectionBody,
      prPatch: {
        headRefOid: '9999999999999999999999999999999999999999',
        labels: [],
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'agent-os/adversarial-gate', conclusion: 'SUCCESS' },
          { __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' },
        ],
      },
      reviews,
      hamTerminalRemediation: hamTerminalEvidence(),
    });
    assert.equal(laterNonHam.status, 0, laterNonHam.stderr);
    const laterVerdict = JSON.parse(laterNonHam.stdout);
    assert.equal(laterVerdict.eligible, false);
    assert.equal(laterVerdict.trace.hamTerminalRemediation.ok, false);
    assert.ok(laterVerdict.reasons.includes('stale-review-head'));

    const missingEvidence = runAmaCheck(tmp, {
      branchProtectionRequired: true,
      protectionBody,
      prPatch: {
        headRefOid: HAM_SHA,
        labels: [],
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'agent-os/adversarial-gate', conclusion: 'SUCCESS' },
          { __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' },
        ],
      },
      reviews,
      hamTerminalRemediation: hamTerminalEvidence({ audit: false, workerClass: 'codex' }),
    });
    assert.equal(missingEvidence.status, 0, missingEvidence.stderr);
    const missingVerdict = JSON.parse(missingEvidence.stdout);
    assert.equal(missingVerdict.eligible, false);
    assert.equal(missingVerdict.trace.hamTerminalRemediation.checks.workerClass, false);
    assert.equal(missingVerdict.trace.hamTerminalRemediation.checks.auditComment, false);

    const forgedAuthor = runAmaCheck(tmp, {
      branchProtectionRequired: true,
      protectionBody,
      prPatch: {
        headRefOid: HAM_SHA,
        labels: [],
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'agent-os/adversarial-gate', conclusion: 'SUCCESS' },
          { __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' },
        ],
      },
      reviews,
      hamTerminalRemediation: hamTerminalEvidence({ auditAuthor: 'codex-worker-bot' }),
    });
    assert.equal(forgedAuthor.status, 0, forgedAuthor.stderr);
    const forgedAuthorVerdict = JSON.parse(forgedAuthor.stdout);
    assert.equal(forgedAuthorVerdict.eligible, false, JSON.stringify(forgedAuthorVerdict, null, 2));
    assert.equal(forgedAuthorVerdict.trace.hamTerminalRemediation.checks.auditCommentAuthor, false);
    assert.equal(forgedAuthorVerdict.trace.hamTerminalRemediation.checks.exactValidation, false);

    const unresolvedCommitIdentity = runAmaCheck(tmp, {
      branchProtectionRequired: true,
      protectionBody,
      prPatch: {
        headRefOid: HAM_SHA,
        labels: [],
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'agent-os/adversarial-gate', conclusion: 'SUCCESS' },
          { __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' },
        ],
      },
      reviews,
      hamTerminalRemediation: hamTerminalEvidence({ commitAuthor: null }),
    });
    assert.equal(unresolvedCommitIdentity.status, 0, unresolvedCommitIdentity.stderr);
    const unresolvedCommitIdentityVerdict = JSON.parse(unresolvedCommitIdentity.stdout);
    assert.deepEqual(unresolvedCommitIdentityVerdict.reasons, ['stale-review-head']);
    assert.equal(
      unresolvedCommitIdentityVerdict.trace.hamTerminalRemediation.checks.commitIdentity,
      false,
    );

    assert.equal(
      unresolvedCommitIdentityVerdict.trace.hamTerminalRemediation.checks.exactValidation,
      true,
    );
    assert.deepEqual(unresolvedCommitIdentityVerdict.trace.hamTerminalRemediation.commitIdentity, {
      authorLoginNull: true, committerLoginNull: true,
    });

    const looseClosedBy = runAmaCheck(tmp, {
      branchProtectionRequired: true,
      protectionBody,
      prPatch: {
        headRefOid: HAM_SHA,
        labels: [],
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'agent-os/adversarial-gate', conclusion: 'SUCCESS' },
          { __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' },
        ],
      },
      reviews,
      hamTerminalRemediation: hamTerminalEvidence({ closedBy: 'hammer-closer (adversarial-pipe-mode)' }),
    });
    assert.equal(looseClosedBy.status, 0, looseClosedBy.stderr);
    const looseClosedByVerdict = JSON.parse(looseClosedBy.stdout);
    assert.deepEqual(looseClosedByVerdict.reasons, ['stale-review-head']);
    assert.equal(looseClosedByVerdict.trace.hamTerminalRemediation.checks.closedBy, false);
    assert.deepEqual(looseClosedByVerdict.trace.hamTerminalRemediation.advisoryShortfall, ['closedBy']);

    const mismatchedCounts = runAmaCheck(tmp, {
      branchProtectionRequired: true,
      protectionBody,
      prPatch: {
        headRefOid: HAM_SHA,
        labels: [],
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'agent-os/adversarial-gate', conclusion: 'SUCCESS' },
          { __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' },
        ],
      },
      reviews,
      hamTerminalRemediation: hamTerminalEvidence({
        remediatedFindings: '2 addressed (0 blocking, 2 non-blocking)',
      }),
    });
    assert.equal(mismatchedCounts.status, 0, mismatchedCounts.stderr);
    const mismatchedCountsVerdict = JSON.parse(mismatchedCounts.stdout);
    assert.deepEqual(mismatchedCountsVerdict.reasons, ['stale-review-head']);
    assert.equal(mismatchedCountsVerdict.trace.hamTerminalRemediation.checks.remediatedFindings, false);
    assert.deepEqual(
      mismatchedCountsVerdict.trace.hamTerminalRemediation.advisoryShortfall,
      ['remediatedFindings'],
    );

    const missingDocCurrency = runAmaCheck(tmp, {
      branchProtectionRequired: true,
      protectionBody,
      prPatch: {
        headRefOid: HAM_SHA,
        labels: [],
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'agent-os/adversarial-gate', conclusion: 'SUCCESS' },
          { __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' },
        ],
      },
      reviews,
      hamTerminalRemediation: hamTerminalEvidence({
        changedFiles: ['migrations/001-add-profile.sql'],
        auditBody: 'HAM audit: addressed Auth path not threaded in src/auth.js and README note is stale in README.md',
        docCurrency: null,
      }),
    });
    assert.equal(missingDocCurrency.status, 0, missingDocCurrency.stderr);
    const missingDocCurrencyVerdict = JSON.parse(missingDocCurrency.stdout);
    assert.deepEqual(missingDocCurrencyVerdict.reasons, ['stale-review-head']);
    assert.equal(missingDocCurrencyVerdict.trace.hamTerminalRemediation.checks.docCurrency, false);
    assert.deepEqual(
      missingDocCurrencyVerdict.trace.hamTerminalRemediation.advisoryShortfall,
      ['docCurrency'],
    );

    const selfAttestedDocUpdate = runAmaCheck(tmp, {
      branchProtectionRequired: true,
      protectionBody,
      prPatch: {
        headRefOid: HAM_SHA,
        labels: [],
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'agent-os/adversarial-gate', conclusion: 'SUCCESS' },
          { __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' },
        ],
      },
      reviews,
      hamTerminalRemediation: hamTerminalEvidence({
        changedFiles: ['migrations/001-add-profile.sql'],
        auditBody: [
          'HAM audit: addressed Auth path not threaded in src/auth.js and README note is stale in README.md.',
          'Doc-currency: updated docs/data-model/catalog.json for changed files migrations/001-add-profile.sql.',
        ].join(' '),
        docCurrency: {
          status: 'updated',
          changedFiles: ['migrations/001-add-profile.sql'],
          docsUpdated: ['docs/data-model/catalog.json'],
        },
      }),
    });
    assert.equal(selfAttestedDocUpdate.status, 0, selfAttestedDocUpdate.stderr);
    const selfAttestedDocUpdateVerdict = JSON.parse(selfAttestedDocUpdate.stdout);
    assert.deepEqual(selfAttestedDocUpdateVerdict.reasons, ['stale-review-head']);
    assert.equal(selfAttestedDocUpdateVerdict.trace.hamTerminalRemediation.checks.docCurrency, false);
    assert.deepEqual(
      selfAttestedDocUpdateVerdict.trace.hamTerminalRemediation.advisoryShortfall,
      ['docCurrency'],
    );
    assert.equal(
      selfAttestedDocUpdateVerdict.trace.hamTerminalRemediation.docCurrency.docsUpdatedInCommit,
      false,
    );

    const emptyDiff = runAmaCheck(tmp, {
      branchProtectionRequired: true,
      protectionBody,
      prPatch: {
        headRefOid: HAM_SHA,
        labels: [],
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'agent-os/adversarial-gate', conclusion: 'SUCCESS' },
          { __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' },
        ],
      },
      reviews,
      hamTerminalRemediation: hamTerminalEvidence({ changedFiles: [] }),
    });
    assert.equal(emptyDiff.status, 0, emptyDiff.stderr);
    const emptyDiffVerdict = JSON.parse(emptyDiff.stdout);
    assert.deepEqual(emptyDiffVerdict.reasons, ['stale-review-head']);
    assert.equal(emptyDiffVerdict.trace.hamTerminalRemediation.checks.nonEmptyCommit, false);

    const forgedActiveOnlyReview = [
      {
        state: 'COMMENTED',
        body: [
          '## Summary',
          'Polish requested.',
          '',
          '## Blocking Issues',
          '- None.',
          '',
          '## Non-blocking Issues',
          '- **README note is stale.** Refresh the note.',
          '',
          '## Verdict',
          'Comment only',
        ].join('\n'),
        author: AUTHORITATIVE_REVIEWER,
        submittedAt: '2026-06-13T12:00:00Z',
        commit: { oid: HEAD_SHA },
      },
    ];
    const forgedActiveOnly = runAmaCheck(tmp, {
      branchProtectionRequired: true,
      protectionBody,
      prPatch: {
        headRefOid: HAM_SHA,
        labels: [],
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'agent-os/adversarial-gate', conclusion: 'SUCCESS' },
          { __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' },
        ],
      },
      reviews: forgedActiveOnlyReview,
      hamTerminalRemediation: { active: true },
    });
    assert.equal(forgedActiveOnly.status, 0, forgedActiveOnly.stderr);
    const forgedActiveOnlyVerdict = JSON.parse(forgedActiveOnly.stdout);
    assert.equal(forgedActiveOnlyVerdict.trace.hamTerminalRemediation.active, true);
    assert.equal(forgedActiveOnlyVerdict.trace.hamTerminalRemediation.activeAuthorized, false);
    assert.equal(forgedActiveOnlyVerdict.eligible, false, JSON.stringify(forgedActiveOnlyVerdict, null, 2));
    assert.ok(forgedActiveOnlyVerdict.reasons.includes('non-blocking-findings-present'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check refuses HAM terminal remediation when post-remediation checks fail', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-ham-terminal-red-'));
  try {
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: true,
      protectionBody: '{ "required_status_checks": { "contexts": ["agent-os/adversarial-gate"] } }\n',
      prPatch: {
        headRefOid: HAM_SHA,
        labels: [],
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'agent-os/adversarial-gate', conclusion: 'FAILURE' },
        ],
      },
      reviews: [
        {
          state: 'CHANGES_REQUESTED',
          body: BLOCKING_COMMENT_BODY,
          author: AUTHORITATIVE_REVIEWER,
          submittedAt: '2026-06-13T12:00:00Z',
          commit: { oid: HEAD_SHA },
        },
      ],
      hamTerminalRemediation: hamTerminalEvidence(),
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.eligible, false);
    assert.equal(verdict.trace.hamTerminalRemediation.marker, 'ham_terminal_remediation_validated');
    assert.ok(verdict.reasons.includes('ci-not-green'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check accepts GitHub-plan protection sentinel only when branch protection is waived', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-waived-protection-'));
  try {
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: false,
      protectionBody: '{ "branchProtectionUnavailable": true, "reason": "github_plan" }\n',
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.eligible, true, JSON.stringify(verdict, null, 2));
    assert.equal(verdict.trace.branchProtection.required, false);
    assert.equal(verdict.trace.branchProtection.ok, true);
    assert.equal(verdict.trace.branchProtection.auditReason, 'branch_protection_requirement_waived');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check accepts unavailable 404-style protection input when branch protection is waived', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-waived-404-protection-'));
  try {
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: false,
      protectionBody: '{ "message": "Branch not protected", "documentation_url": "https://docs.github.com/rest/branches/branch-protection#get-branch-protection", "status": "404" }\n',
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.eligible, true, JSON.stringify(verdict, null, 2));
    assert.equal(verdict.trace.branchProtection.required, false);
    assert.equal(verdict.trace.branchProtection.ok, true);
    assert.equal(verdict.trace.branchProtection.auditReason, 'branch_protection_requirement_waived');
    assert.ok(!verdict.reasons.includes('branch-protection-missing-gate'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check maps 403 protection fixtures to canonical forbidden reason', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-403-protection-'));
  try {
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: true,
      protectionBody: '{ "message": "Resource not accessible by integration", "status": "403" }\n',
      prPatch: {
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
      },
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.eligible, false, JSON.stringify(verdict, null, 2));
    assert.equal(verdict.trace.branchProtection.observedReason, 'branch-protection-forbidden');
    assert.ok(verdict.reasons.includes('branch-protection-missing-gate'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check accepts ordinary protection JSON when branch protection is waived', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-waived-protection-json-'));
  try {
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: false,
      protectionBody: '{ "required_status_checks": { "contexts": ["agent-os/adversarial-gate"] } }\n',
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.eligible, true, JSON.stringify(verdict, null, 2));
    assert.equal(verdict.trace.branchProtection.required, false);
    assert.equal(verdict.trace.branchProtection.ok, true);
    assert.equal(verdict.trace.branchProtection.auditReason, 'branch_protection_requirement_waived');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check rejects malformed protection input when branch protection is waived', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-waived-malformed-protection-'));
  try {
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: false,
      protectionBody: '',
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /failed to load input JSON/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check rejects GitHub-plan protection sentinel when branch protection is required', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-required-sentinel-protection-'));
  try {
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: true,
      protectionBody: '{ "branchProtectionUnavailable": true, "reason": "github_plan" }\n',
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /branch protection is required/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check keeps branch protection enforced when required=true and the gate context is missing', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-required-missing-gate-'));
  try {
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: true,
      protectionBody: '{ "message": "Branch not protected", "status": "404" }\n',
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.eligible, false);
    assert.ok(verdict.reasons.includes('branch-protection-missing-gate'));
    assert.equal(verdict.trace.branchProtection.required, true);
    assert.equal(verdict.trace.branchProtection.ok, false);
    assert.equal(verdict.trace.branchProtection.auditReason, null);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// HAMBG-02: GitHub's live answers, through the hammer prompt's own fetch loop,
// into ama-check. Waived: both inputs are accepted. Required: the github_plan
// sentinel is a hard input error and the 404 fails the gate closed.
for (const { name, fetch, observedReason } of [
  {
    name: 'agent-os free-plan 403',
    fetch: { stderr: GITHUB_PLAN_UNAVAILABLE_STDERR },
    observedReason: 'branch-protection-unavailable-github-plan',
  },
  {
    name: 'adversarial-review "Branch not protected" 404',
    fetch: { stdout: BRANCH_NOT_PROTECTED_STDOUT, stderr: BRANCH_NOT_PROTECTED_STDERR },
    observedReason: 'branch-protection-missing',
  },
]) {
  test(`hammer protection fetch output for the ${name} passes ama-check when protection is waived`, () => {
    const fetched = runHammerProtectionFetch(fetch);
    assert.equal(fetched.status, 0, fetched.stderr);
    const tmp = mkdtempSync(join(tmpdir(), 'ama-check-hambg02-waived-'));
    try {
      const result = runAmaCheck(tmp, {
        branchProtectionRequired: false,
        protectionBody: fetched.protectionBody,
      });
      assert.equal(result.status, 0, result.stderr);
      const verdict = JSON.parse(result.stdout);
      assert.equal(verdict.eligible, true, JSON.stringify(verdict, null, 2));
      assert.equal(verdict.trace.branchProtection.observedReason, observedReason);
      assert.equal(verdict.trace.branchProtection.auditReason, 'branch_protection_requirement_waived');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test(`hammer protection fetch output for the ${name} fails closed when protection is required`, () => {
    const fetched = runHammerProtectionFetch(fetch);
    assert.equal(fetched.status, 0, fetched.stderr);
    const tmp = mkdtempSync(join(tmpdir(), 'ama-check-hambg02-required-'));
    try {
      const result = runAmaCheck(tmp, {
        branchProtectionRequired: true,
        protectionBody: fetched.protectionBody,
      });
      if (observedReason === 'branch-protection-unavailable-github-plan') {
        assert.equal(result.status, 1);
        assert.match(result.stderr, /branch protection is required/);
        return;
      }
      assert.equal(result.status, 0, result.stderr);
      const verdict = JSON.parse(result.stdout);
      assert.equal(verdict.eligible, false);
      assert.ok(verdict.reasons.includes('branch-protection-missing-gate'));
      assert.equal(verdict.trace.branchProtection.observedReason, observedReason);
      assert.equal(verdict.trace.branchProtection.auditReason, null);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
}

test('ama-check classifies protection fixtures with the configured gate context override', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-required-custom-gate-'));
  try {
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: true,
      protectionBody: '{ "required_status_checks": { "contexts": ["galileo/adversarial-gate"] } }\n',
      env: {
        ADV_GATE_STATUS_CONTEXT: 'galileo/adversarial-gate',
      },
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.eligible, true, JSON.stringify(verdict, null, 2));
    assert.ok(!verdict.reasons.includes('branch-protection-missing-gate'));
    assert.equal(verdict.trace.branchProtection.ok, true);
    assert.equal(verdict.trace.branchProtection.observedReason, 'required-context-present');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check fails closed on empty protection snapshot when branch protection is required', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-required-protection-'));
  try {
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: true,
      protectionBody: '{}\n',
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.eligible, false);
    assert.ok(verdict.reasons.includes('branch-protection-missing-gate'));
    assert.equal(verdict.trace.branchProtection.required, true);
    assert.equal(verdict.trace.branchProtection.ok, false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check: exhausted cycle still requires validated HAM evidence for request-changes', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-final-hammer-'));
  try {
    const rootDir = join(tmp, 'root');
    writeCompletedLedgerJob(rootDir, { currentRound: 2, maxRounds: 2 });
    const paths = {
      pr: join(tmp, 'pr.json'),
      reviews: join(tmp, 'reviews.json'),
      protection: join(tmp, 'protection.json'),
      timeline: join(tmp, 'timeline.json'),
    };
    // Request-changes verdict, no operator-approved, branch protection required
    // but the snapshot has NO required context → normally blocked on
    // verdict-not-settled-success + branch-protection-missing-gate.
    writeJson(paths.pr, {
      number: 1234, headRefOid: HEAD_SHA, state: 'OPEN', isDraft: false,
      mergeStateStatus: 'MERGEABLE',
      labels: [],
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'lint', conclusion: 'SUCCESS' }],
      author: { login: 'codex-worker-bot' }, baseRefName: 'main',
    });
    writeJson(paths.reviews, {
      reviews: [{ state: 'CHANGES_REQUESTED', submittedAt: '2026-06-13T12:00:00Z', commit: { oid: HEAD_SHA } }],
    });
    writeFileSync(paths.protection, '{}'); // no required contexts
    writeJson(paths.timeline, []);
    const configPath = writeConfig(tmp, { branchProtectionRequired: true });
    const run = (exhausted) => spawnSync(process.execPath, [
      AMA_CHECK,
      '--pr', paths.pr, '--reviews', paths.reviews, '--protection', paths.protection,
      '--timeline', paths.timeline, '--reviewed-sha', HEAD_SHA, '--risk-class', 'low',
      '--reviewer', 'codex',
      '--repo', REPO, '--root-dir', rootDir,
      '--review-cycle-exhausted', exhausted,
    ], { encoding: 'utf8', env: { ...process.env, AGENT_OS_CONFIG_PATH: configPath } });

    // Not exhausted → blocked.
    const strict = JSON.parse(run('false').stdout);
    assert.equal(strict.eligible, false);
    assert.ok(strict.reasons.includes('verdict-not-settled-success'));

    // Exhausted without HAM terminal-remediation evidence is not merge
    // authority by itself.
    const hammer = JSON.parse(run('true').stdout);
    assert.equal(hammer.eligible, false, JSON.stringify(hammer, null, 2));
    assert.equal(hammer.trace.finalHammer.active, true);
    assert.ok(hammer.reasons.includes('verdict-not-settled-success'));
    assert.ok(!hammer.trace.finalHammer.waived.includes('verdict-not-settled-success'));
    assert.ok(hammer.reasons.includes('branch-protection-missing-gate'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check: exhausted request-changes with blocking findings still requires review of the validated HAM head', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-final-hammer-ham-authority-'));
  try {
    const rootDir = join(tmp, 'root');
    writeCompletedLedgerJob(rootDir, { currentRound: 2, maxRounds: 2 });
    const protectionBody = '{ "required_status_checks": { "contexts": ["agent-os/adversarial-gate"] } }\n';
    const reviews = [
      {
        state: 'CHANGES_REQUESTED',
        body: BLOCKING_COMMENT_BODY,
        author: AUTHORITATIVE_REVIEWER,
        submittedAt: '2026-06-13T12:00:00Z',
        commit: { oid: HEAD_SHA },
      },
    ];
    const run = runAmaCheck(tmp, {
      branchProtectionRequired: true,
      protectionBody,
      prPatch: {
        headRefOid: HAM_SHA,
        labels: [],
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'agent-os/adversarial-gate', conclusion: 'SUCCESS' },
          { __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' },
        ],
      },
      reviews,
      hamTerminalRemediation: hamTerminalEvidence(),
      reviewCycleExhausted: true,
      rootDir,
    });
    assert.equal(run.status, 0, run.stderr);
    const verdict = JSON.parse(run.stdout);
    assert.deepEqual(verdict.reasons, ['stale-review-head']);
    assert.equal(verdict.trace.verdict.operatorOverride, false);
    assert.equal(verdict.trace.finalHammer.active, true);
    assert.equal(
      verdict.trace.hamTerminalRemediation.marker,
      'ham_terminal_remediation_validated',
    );
    assert.ok(verdict.trace.hamTerminalRemediation.waived.includes('blocking-findings-present'));
    assert.ok(verdict.trace.hamTerminalRemediation.waived.includes('verdict-not-settled-success'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check recomputes final-hammer exhaustion from raised closer-time ledger budget', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-final-hammer-raised-budget-'));
  try {
    const rootDir = join(tmp, 'root');
    writeCompletedLedgerJob(rootDir, { currentRound: 2, maxRounds: 6 });
    const paths = {
      pr: join(tmp, 'pr.json'),
      reviews: join(tmp, 'reviews.json'),
      protection: join(tmp, 'protection.json'),
      timeline: join(tmp, 'timeline.json'),
    };
    writeJson(paths.pr, {
      number: 1234, headRefOid: HEAD_SHA, state: 'OPEN', isDraft: false,
      mergeStateStatus: 'MERGEABLE',
      labels: [],
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'lint', conclusion: 'SUCCESS' }],
      author: { login: 'codex-worker-bot' }, baseRefName: 'main',
    });
    writeJson(paths.reviews, {
      reviews: [{ state: 'CHANGES_REQUESTED', submittedAt: '2026-06-13T12:00:00Z', commit: { oid: HEAD_SHA } }],
    });
    writeFileSync(paths.protection, '{}');
    writeJson(paths.timeline, []);
    const configPath = writeConfig(tmp, { branchProtectionRequired: true });
    const result = spawnSync(process.execPath, [
      AMA_CHECK,
      '--pr', paths.pr, '--reviews', paths.reviews, '--protection', paths.protection,
      '--timeline', paths.timeline, '--reviewed-sha', HEAD_SHA, '--risk-class', 'low',
      '--reviewer', 'codex',
      '--repo', REPO, '--root-dir', rootDir,
      '--review-cycle-exhausted', 'true',
    ], { encoding: 'utf8', env: { ...process.env, AGENT_OS_CONFIG_PATH: configPath } });

    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.eligible, false);
    assert.equal(verdict.trace.finalHammer.active, false);
    assert.ok(verdict.reasons.includes('verdict-not-settled-success'));
    assert.ok(verdict.reasons.includes('branch-protection-missing-gate'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check fails closed when final-hammer recomputation lacks repo identity', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-final-hammer-missing-repo-'));
  try {
    const rootDir = join(tmp, 'root');
    writeCompletedLedgerJob(rootDir, { currentRound: 2, maxRounds: 2 });
    const paths = {
      pr: join(tmp, 'pr.json'),
      reviews: join(tmp, 'reviews.json'),
      protection: join(tmp, 'protection.json'),
      timeline: join(tmp, 'timeline.json'),
    };
    writeJson(paths.pr, {
      number: 1234, headRefOid: HEAD_SHA, state: 'OPEN', isDraft: false,
      mergeStateStatus: 'MERGEABLE',
      labels: [],
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'lint', conclusion: 'SUCCESS' }],
      author: { login: 'codex-worker-bot' }, baseRefName: 'main',
    });
    writeJson(paths.reviews, {
      reviews: [{ state: 'CHANGES_REQUESTED', submittedAt: '2026-06-13T12:00:00Z', commit: { oid: HEAD_SHA } }],
    });
    writeFileSync(paths.protection, '{}');
    writeJson(paths.timeline, []);
    const configPath = writeConfig(tmp, { branchProtectionRequired: true });
    const result = spawnSync(process.execPath, [
      AMA_CHECK,
      '--pr', paths.pr, '--reviews', paths.reviews, '--protection', paths.protection,
      '--timeline', paths.timeline, '--reviewed-sha', HEAD_SHA, '--risk-class', 'low',
      '--reviewer', 'codex',
      '--root-dir', rootDir,
      '--review-cycle-exhausted', 'true',
    ], { encoding: 'utf8', env: { ...process.env, AGENT_OS_CONFIG_PATH: configPath } });

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /failed to recompute review-cycle exhaustion/);
    assert.match(result.stderr, /missing --repo/);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.eligible, false);
    assert.equal(verdict.trace.finalHammer.active, false);
    assert.ok(verdict.reasons.includes('verdict-not-settled-success'));
    assert.ok(verdict.reasons.includes('branch-protection-missing-gate'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// --- Regression: closer pre-merge blocking-finding classification ----------
//
// Before this fix, `buildReviewState` never populated `blockingFindingState`
// / `blockingFindingCount`, so the eligibility predicate's
// `classifyBlockingFindings` returned `{ known: false }` for EVERY PR. That
// pushed `blocking-findings-unknown` + `verdict-not-settled-success` and the
// AMA closer deferred every settled-success closure on the pre-merge
// re-verification — while the watcher's eligibility pass (which set these
// fields from the durable job) passed. Net effect on AMA-enabled hosts:
// zero autonomous closures; the watcher looped recovery-fallback ->
// merge-agent (which the AMA-06A admit gate then refused). These tests pin
// the on-head body as the source of truth and the fail-closed default.

test('ama-check classifies a settled comment-only on-head review as eligible (blocking-findings known:0)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-settled-comment-'));
  try {
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: false,
      protectionBody: '{ "branchProtectionUnavailable": true, "reason": "github_plan" }\n',
      // No operator-approved label: eligibility must come from the settled
      // verdict + known-zero blocking findings, NOT an override.
      prPatch: { labels: [], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
      reviews: [
        {
          state: 'COMMENTED',
          body: SETTLED_COMMENT_BODY,
          author: AUTHORITATIVE_REVIEWER,
          submittedAt: '2026-06-15T12:00:00Z',
          commit: { oid: HEAD_SHA },
        },
      ],
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.trace.verdict.blockingFindings.known, true, JSON.stringify(verdict, null, 2));
    assert.equal(verdict.trace.verdict.blockingFindings.count, 0);
    assert.equal(verdict.trace.verdict.settledSuccess, true);
    assert.ok(!verdict.reasons.includes('blocking-findings-unknown'));
    assert.ok(!verdict.reasons.includes('verdict-not-settled-success'));
    assert.equal(verdict.eligible, true, JSON.stringify(verdict, null, 2));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check blocks direct close for settled comment-only with open non-blocking findings', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-nonblocking-present-'));
  try {
    const body = [
      '## Summary',
      'Looks good with follow-up.',
      '',
      '## Blocking Issues',
      '- None.',
      '',
      '## Non-blocking Issues',
      '- **README note is stale.** Refresh the note.',
      '',
      '## Verdict',
      'Comment only',
    ].join('\n');
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: false,
      protectionBody: '{ "branchProtectionUnavailable": true, "reason": "github_plan" }\n',
      prPatch: { labels: [], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
      reviews: [
        {
          state: 'COMMENTED',
          body,
          author: AUTHORITATIVE_REVIEWER,
          submittedAt: '2026-06-15T12:00:00Z',
          commit: { oid: HEAD_SHA },
        },
      ],
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.trace.verdict.nonBlockingFindings.known, true, JSON.stringify(verdict, null, 2));
    assert.equal(verdict.trace.verdict.nonBlockingFindings.count, 1);
    assert.ok(verdict.reasons.includes('non-blocking-findings-present'));
    assert.equal(verdict.eligible, false, JSON.stringify(verdict, null, 2));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check fails closed on an Approved body missing its non-blocking section', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-approved-no-nonblocking-'));
  try {
    const body = [
      '## Summary',
      'Clean.',
      '',
      '## Blocking Issues',
      '- None.',
      '',
      '## Verdict',
      'Approved',
    ].join('\n');
    const result = runAmaCheck(tmp, {
      timeline: [],
      branchProtectionRequired: false,
      protectionBody: '{ "branchProtectionUnavailable": true, "reason": "github_plan" }\n',
      prPatch: { labels: [], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
      reviews: [
        {
          state: 'APPROVED',
          body,
          author: AUTHORITATIVE_REVIEWER,
          submittedAt: '2026-06-15T12:00:00Z',
          commit: { oid: HEAD_SHA },
        },
      ],
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.trace.verdict.nonBlockingFindings.known, false, JSON.stringify(verdict, null, 2));
    assert.equal(verdict.trace.verdict.nonBlockingFindings.count, 0);
    assert.equal(verdict.trace.verdict.settledSuccess, false);
    assert.equal(verdict.eligible, false, JSON.stringify(verdict, null, 2));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check fails closed when authoritative settled body is blank', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-blank-body-'));
  try {
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: false,
      protectionBody: '{ "branchProtectionUnavailable": true, "reason": "github_plan" }\n',
      prPatch: { labels: [], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
      reviews: [
        {
          state: 'COMMENTED',
          body: '',
          author: AUTHORITATIVE_REVIEWER,
          submittedAt: '2026-06-15T12:00:00Z',
          commit: { oid: HEAD_SHA },
        },
      ],
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.trace.verdict.nonBlockingFindings.known, false, JSON.stringify(verdict, null, 2));
    assert.equal(verdict.eligible, false, JSON.stringify(verdict, null, 2));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check strict_non_blocking_remediation=false restores prior direct-close behavior', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-nonblocking-strict-off-'));
  try {
    const db = openReviewStateDb(tmp);
    ensureReviewStateSchema(db);
    db.prepare(`INSERT INTO reviewed_prs (repo, pr_number, reviewed_at, reviewer, pr_state, revision_ref)
      VALUES (?, 1234, ?, 'codex', 'open', ?)`).run(REPO, '2026-06-15T12:00:00Z', HEAD_SHA);
    db.close();
    const body = [
      '## Summary',
      'Looks good with follow-up.',
      '',
      '## Blocking Issues',
      '- None.',
      '',
      '## Non-blocking Issues',
      '- **README note is stale.** Refresh the note.',
      '',
      '## Verdict',
      'Comment only',
    ].join('\n');
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: false,
      protectionBody: '{ "branchProtectionUnavailable": true, "reason": "github_plan" }\n',
      strictNonBlockingRemediation: false,
      prPatch: { labels: [], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
      reviews: [
        {
          state: 'COMMENTED',
          body,
          author: AUTHORITATIVE_REVIEWER,
          submittedAt: '2026-06-15T12:00:00Z',
          commit: { oid: HEAD_SHA },
        },
      ],
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.trace.verdict.strictNonBlockingRemediation, false);
    assert.equal(verdict.trace.verdict.settledSuccess, true);
    assert.equal(verdict.eligible, true, JSON.stringify(verdict, null, 2));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check fails closed when a settled comment-only body omits the blocking section entirely', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-missing-blocking-section-'));
  try {
    // A settled `Comment only` verdict whose body has NO `## Blocking Issues`
    // section at all. The shared merge-agent classifier is lenient here
    // (returns known:0 for a non-request-changes body lacking the section);
    // the AMA path must NOT trust that — absence of structured blocker
    // evidence is not evidence of zero blockers. Park at unknown.
    const noBlockingSectionBody = [
      '## Summary',
      'Looks fine.',
      '',
      '## Verdict',
      'Comment only',
    ].join('\n');
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: false,
      protectionBody: '{ "branchProtectionUnavailable": true, "reason": "github_plan" }\n',
      prPatch: { labels: [], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
      reviews: [
        {
          state: 'COMMENTED',
          body: noBlockingSectionBody,
          author: AUTHORITATIVE_REVIEWER,
          submittedAt: '2026-06-15T12:00:00Z',
          commit: { oid: HEAD_SHA },
        },
      ],
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.trace.verdict.blockingFindings.known, false, JSON.stringify(verdict, null, 2));
    assert.ok(verdict.reasons.includes('blocking-findings-unknown'));
    assert.equal(verdict.eligible, false, JSON.stringify(verdict, null, 2));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check counts a populated blocking section on the on-head review (not synthesized known:0)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-blocking-present-'));
  try {
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: false,
      protectionBody: '{ "branchProtectionUnavailable": true, "reason": "github_plan" }\n',
      prPatch: { labels: [], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
      reviews: [
        {
          state: 'CHANGES_REQUESTED',
          body: BLOCKING_COMMENT_BODY,
          author: AUTHORITATIVE_REVIEWER,
          submittedAt: '2026-06-15T12:00:00Z',
          commit: { oid: HEAD_SHA },
        },
      ],
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.trace.verdict.blockingFindings.known, true, JSON.stringify(verdict, null, 2));
    assert.ok(verdict.trace.verdict.blockingFindings.count >= 1);
    assert.ok(verdict.reasons.includes('blocking-findings-present'));
    assert.equal(verdict.eligible, false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check fails closed to blocking-findings-unknown when no review is on the reviewed head', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-no-onhead-review-'));
  try {
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: false,
      protectionBody: '{ "branchProtectionUnavailable": true, "reason": "github_plan" }\n',
      prPatch: { labels: [], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
      // Review is on a DIFFERENT commit than --reviewed-sha. Never synthesize
      // known:0 from an off-head body.
      reviews: [
        {
          state: 'COMMENTED',
          body: SETTLED_COMMENT_BODY,
          author: AUTHORITATIVE_REVIEWER,
          submittedAt: '2026-06-15T12:00:00Z',
          commit: { oid: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' },
        },
      ],
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.trace.verdict.blockingFindings.known, false, JSON.stringify(verdict, null, 2));
    assert.ok(verdict.reasons.includes('blocking-findings-unknown'));
    assert.equal(verdict.eligible, false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check ignores a newer same-head review from a non-authoritative author', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-ignore-operator-comment-'));
  try {
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: false,
      protectionBody: '{ "branchProtectionUnavailable": true, "reason": "github_plan" }\n',
      prPatch: { labels: [], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
      reviews: [
        {
          state: 'CHANGES_REQUESTED',
          body: BLOCKING_COMMENT_BODY,
          author: AUTHORITATIVE_REVIEWER,
          submittedAt: '2026-06-15T12:00:00Z',
          commit: { oid: HEAD_SHA },
        },
        {
          state: 'COMMENTED',
          body: 'LGTM',
          author: { login: 'paul-the-operator' },
          submittedAt: '2026-06-15T12:05:00Z',
          commit: { oid: HEAD_SHA },
        },
      ],
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.trace.verdict.normalized, 'request-changes', JSON.stringify(verdict, null, 2));
    assert.ok(verdict.reasons.includes('blocking-findings-present'));
    assert.equal(verdict.eligible, false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check fails closed on a newer same-head reviewer comment without a normalizable Verdict', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-ignore-unstructured-comment-'));
  try {
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: false,
      protectionBody: '{ "branchProtectionUnavailable": true, "reason": "github_plan" }\n',
      prPatch: { labels: [], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
      reviews: [
        {
          state: 'CHANGES_REQUESTED',
          body: BLOCKING_COMMENT_BODY,
          author: AUTHORITATIVE_REVIEWER,
          submittedAt: '2026-06-15T12:00:00Z',
          commit: { oid: HEAD_SHA },
        },
        {
          state: 'COMMENTED',
          body: 'LGTM',
          author: AUTHORITATIVE_REVIEWER,
          submittedAt: '2026-06-15T12:05:00Z',
          commit: { oid: HEAD_SHA },
        },
      ],
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.trace.verdict.normalized, '', JSON.stringify(verdict, null, 2));
    assert.equal(verdict.trace.verdict.blockingFindings.known, false);
    assert.ok(verdict.reasons.includes('blocking-findings-unknown'));
    assert.ok(verdict.reasons.includes('verdict-not-settled-success'));
    assert.equal(verdict.eligible, false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check does not search past an unknown newest same-head authoritative verdict', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-newest-unknown-authoritative-'));
  try {
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: false,
      protectionBody: '{ "branchProtectionUnavailable": true, "reason": "github_plan" }\n',
      prPatch: { labels: [], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
      reviews: [
        {
          state: 'COMMENTED',
          body: SETTLED_COMMENT_BODY,
          author: CODEX_REVIEWER,
          submittedAt: '2026-06-15T12:00:00Z',
          commit: { oid: HEAD_SHA },
        },
        {
          state: 'COMMENTED',
          body: '## Summary\nAmbiguous.\n\n## Blocking Issues\n- None.\n\n## Verdict\n\nUnclear',
          author: CODEX_REVIEWER,
          submittedAt: '2026-06-15T12:05:00Z',
          commit: { oid: HEAD_SHA },
        },
      ],
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.trace.verdict.normalized, '', JSON.stringify(verdict, null, 2));
    assert.equal(verdict.trace.verdict.blockingFindings.known, false);
    assert.ok(verdict.reasons.includes('blocking-findings-unknown'));
    assert.equal(verdict.eligible, false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check scopes Codex authority and ignores a newer Claude-family clean review', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-codex-authority-'));
  try {
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: false,
      protectionBody: '{ "branchProtectionUnavailable": true, "reason": "github_plan" }\n',
      prPatch: { labels: [], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
      reviewer: 'codex',
      reviews: [
        {
          state: 'CHANGES_REQUESTED',
          body: BLOCKING_COMMENT_BODY,
          author: CODEX_REVIEWER,
          submittedAt: '2026-06-15T12:00:00Z',
          commit: { oid: HEAD_SHA },
        },
        {
          state: 'COMMENTED',
          body: SETTLED_COMMENT_BODY,
          author: CLAUDE_REVIEWER,
          submittedAt: '2026-06-15T12:05:00Z',
          commit: { oid: HEAD_SHA },
        },
      ],
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.trace.verdict.normalized, 'request-changes', JSON.stringify(verdict, null, 2));
    assert.ok(verdict.reasons.includes('blocking-findings-present'));
    assert.equal(verdict.eligible, false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ama-check scopes Claude authority and ignores a newer Codex-family clean review', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-check-claude-authority-'));
  try {
    const result = runAmaCheck(tmp, {
      branchProtectionRequired: false,
      protectionBody: '{ "branchProtectionUnavailable": true, "reason": "github_plan" }\n',
      prPatch: { labels: [], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
      reviewer: 'claude-code',
      reviews: [
        {
          state: 'CHANGES_REQUESTED',
          body: BLOCKING_COMMENT_BODY,
          author: CLAUDE_REVIEWER,
          submittedAt: '2026-06-15T12:00:00Z',
          commit: { oid: HEAD_SHA },
        },
        {
          state: 'COMMENTED',
          body: SETTLED_COMMENT_BODY,
          author: CODEX_REVIEWER,
          submittedAt: '2026-06-15T12:05:00Z',
          commit: { oid: HEAD_SHA },
        },
      ],
    });
    assert.equal(result.status, 0, result.stderr);
    const verdict = JSON.parse(result.stdout);
    assert.equal(verdict.trace.verdict.normalized, 'request-changes', JSON.stringify(verdict, null, 2));
    assert.ok(verdict.reasons.includes('blocking-findings-present'));
    assert.equal(verdict.eligible, false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});


test('HAMPREDICATE-01: whole CLI predicate retains API signature evidence and git identity', t => {
  const tmp = mkdtempSync(join(tmpdir(), 'ham-publication-identity-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const original = hamCommitFixture();
  const api = { ...original, committer: { login: 'web-flow' },
    commit: { ...original.commit, verification: { verified: true, reason: 'valid' } } };
  for (const [commit, accepted] of [
    [api, true], [original, true],
    [{ ...api, commit: { ...api.commit, verification: { verified: false, reason: 'unsigned' } } }, false],
    [{ ...api, commit: { ...api.commit, verification: { verified: true, reason: 'invalid' } } }, false],
    [{ ...api, author: { login: 'foreign-builder' } }, false],
    [{ ...api, committer: { login: 'foreign-committer' } }, false],
  ]) {
    const run = runAmaCheck(tmp, {
      branchProtectionRequired: true,
      protectionBody: '{"required_status_checks":{"contexts":["agent-os/adversarial-gate"]}}',
      prPatch: { headRefOid: HAM_SHA, labels: [], statusCheckRollup: [
        { name: 'agent-os/adversarial-gate', conclusion: 'SUCCESS' },
        { name: 'test', conclusion: 'SUCCESS' },
      ] },
      reviews: [{ state: 'CHANGES_REQUESTED', body: BLOCKING_COMMENT_BODY,
        author: AUTHORITATIVE_REVIEWER, submittedAt: '2026-01-01T12:00:00Z', commit: { oid: HEAD_SHA } }],
      hamTerminalRemediation: hamTerminalEvidence(), publishedCommit: commit, reviewCycleExhausted: true,
    });
    const verdict = JSON.parse(run.stdout);
    assert.equal(verdict.trace.hamTerminalRemediation.checks.commitIdentity, accepted);
    assert.deepEqual(verdict.reasons, ['stale-review-head']);
  }
});
