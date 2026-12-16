import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { resolveGuardForbiddenNonBlocking, filterGuardForbiddenFindings } from '../src/guard-forbidden-paths.mjs';
import { parseNonBlockingFindingsSection } from '../src/kernel/review-findings.mjs';
import { isEligibleForAmaClosure } from '../src/ama/eligibility.mjs';
import { buildHamTerminalRemediationEvidenceFromGroundTruth } from '../src/ama/dispatch-closer.mjs';

const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const GATE = 'fixture/adversarial-gate';
const guards = [{ check: 'Reject generated catalog edits', path: 'docs/CATALOG.md' }];
const card = '- **Missing generated catalog**\n  - **File:** `docs/CATALOG.md`\n  - **Problem:** The new incident report is missing from the generated catalog.\n  - **Recommended fix:** Commit the regenerated `docs/CATALOG.md`.';
const review = `## Summary\nOne incident report added.\n## Blocking issues\n- None.\n## Non-blocking issues\n${card}\n## Verdict\nComment only\n`;

function runPolicyCli(t, body, { specPaths = [], reviewedHead = HEAD, targetHead = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'reviewguard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const reviewFile = join(dir, 'review.md');
  const callsFile = join(dir, 'calls.jsonl');
  writeFileSync(reviewFile, body);
  writeFileSync(join(dir, 'gh'), `#!${process.execPath}\n`
    + `import { appendFileSync } from 'node:fs';\n`
    + `const args = process.argv.slice(2); appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify(args) + '\\n');\n`
    + `const endpoint = args.find(arg => arg.startsWith('repos/'));\n`
    + `if (endpoint === 'repos/example/manual/pulls/1') process.stdout.write('${BASE}\\t${HEAD}\\n');\n`
    + `else if (endpoint === 'repos/example/manual/pulls/1/files') process.stdout.write('[]');\n`
    + `else if (endpoint === 'repos/example/manual/contents/.github/workflows/repo-guards.yml?ref=${'b'.repeat(40)}') process.stdout.write(${JSON.stringify('jobs:\n  guards:\n    steps:\n      - name: Reject generated catalog edits\n        run: python3 scripts/check-generated-index-pr-diff.py --base BASE --head HEAD\n')});\n`
    + `else if (endpoint === 'repos/example/manual/contents/scripts/check-generated-index-pr-diff.py?ref=${'b'.repeat(40)}') process.stdout.write('GENERATED_PATHS = ("docs/CATALOG.md",)\\n');\n`
    + `else if (endpoint === 'repos/example/manual/contents/projects/demo/plan.json?ref=${BASE}') { process.stderr.write('HTTP 404'); process.exitCode = 1; }\n`
    + `else if (endpoint === 'repos/example/manual/contents/projects/demo/plan.json?ref=${HEAD}') process.stdout.write('{"planId":"head-plan"}');\n`
    + `else if (endpoint === 'repos/example/manual/commits/${BASE}') process.stdout.write('{"sha":"${BASE}"}');\n`
    + `else if (endpoint === 'repos/example/manual/git/trees/${BASE}?recursive=1') process.stdout.write('{"truncated":false,"tree":[{"type":"blob","path":"projects/demo/settings.json"}]}');\n`
    + `else if (endpoint === 'repos/example/manual/contents/projects/demo/settings.json?ref=${BASE}') process.stdout.write('{"enabled":true}');\n`
    + `else { process.stderr.write('unexpected fixture API call'); process.exitCode = 1; }\n`, { mode: 0o755 });
  const stdout = execFileSync(process.execPath, [resolve('bin/guard-forbidden-paths.mjs'), 'example/manual', '1', reviewFile, 'true', ...specPaths], {
    timeout: 10_000, encoding: 'utf8', env: {
      ...process.env, PATH: `${dir}:${process.env.PATH}`, HAM_REVIEWED_SHA: reviewedHead, HAM_TARGET_REMEDIATION_SHA: targetHead,
    },
  });
  const calls = readFileSync(callsFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const validPin = [targetHead, reviewedHead].find(pin => /^[a-f0-9]{40}$/i.test(pin));
  if (validPin?.toLowerCase() !== HEAD && (targetHead || reviewedHead)) assert.equal(calls.length, 3);
  else if (!specPaths.length) assert.equal(calls.length, 4);
  else {
    for (const endpoint of [`commits/${BASE}`, `git/trees/${BASE}?recursive=1`,
      `contents/projects/demo/plan.json?ref=${HEAD}`, `contents/projects/demo/settings.json?ref=${BASE}`]) {
      assert.equal(calls.filter(args => args.includes(`repos/example/manual/${endpoint}`)).length, 1, endpoint);
    }
  }
  assert.ok(calls.every(args => !args.includes('POST') && !args.includes('PATCH')));
  return JSON.parse(stdout);
}

test('the guard checks a planned spec on the reviewed head even when the PR file list is empty', t => {
  const specPaths = ['projects/demo/SPEC.md'];
  assert.deepEqual(runPolicyCli(t, review, { specPaths }).packLiveness, [{
    slug: 'demo', live: false, reason: 'no-non-terminal-dag-runs', planPaths: ['projects/demo/plan.json'],
  }]);
  assert.equal(runPolicyCli(t, review, { specPaths, reviewedHead: 'c'.repeat(40) }).packLiveness, null);
});

test('the guard prefers the normalized dispatch target and refuses a moved target', t => {
  const specPaths = ['projects/demo/SPEC.md'];
  assert.equal(runPolicyCli(t, review, {
    specPaths, reviewedHead: 'c'.repeat(40), targetHead: HEAD.toUpperCase(),
  }).packLiveness[0]?.live, false);
  assert.equal(runPolicyCli(t, review, { specPaths, targetHead: 'c'.repeat(40) }).packLiveness, null);
  assert.equal(runPolicyCli(t, review, { specPaths, targetHead: 'unknown' }).packLiveness[0]?.live, false);
  assert.equal(runPolicyCli(t, review, { specPaths, targetHead: 'unknown', reviewedHead: '' }).packLiveness, null);
});

function close(body, policy) {
  const findings = parseNonBlockingFindingsSection(body);
  const file = { filename: 'docs/reports/new-report.md', status: 'added', additions: 1, deletions: 0, patch: '@@ -0,0 +1 @@\n+Incident report' };
  const commit = { sha: HEAD, parentSha: 'b'.repeat(40), changedFiles: [file.filename],
    primaryChange: { headSha: HEAD, ciCost: { headSha: HEAD, ok: true }, hasHammerCommits: false,
      primaryHead: HEAD, mergeBase: 'b'.repeat(40), primaryFiles: [file], finalFiles: [file] } };
  const auditComment = { author: 'hammer-worker', body: [
    '<!-- hq:ham-terminal-remediation:audit -->', '**Findings addressed**', policy.auditDetails,
    'Doc-currency: updated docs/reports/new-report.md.',
    `HAM-Base-Head: ${HEAD}`, `HAM-Validated-Head: ${HEAD}`,
  ].join('\n') };
  const evidence = buildHamTerminalRemediationEvidenceFromGroundTruth({ reviewedHead: HEAD, verifiedCommit: commit, verifiedAuditComment: auditComment });
  const result = isEligibleForAmaClosure({ verdict: 'comment-only', headSha: HEAD, riskClass: 'low',
    remediationPending: false, blockingFindingState: 'known', blockingFindingCount: 0,
    nonBlockingFindingState: 'known', nonBlockingFindingCount: findings.length,
    nonBlockingFindingIdentities: findings.map(finding => finding.title) },
  { prNumber: 1, headSha: HEAD, isOpen: true, isDraft: false, mergeableState: 'MERGEABLE', labels: [],
    statusCheckRollup: [{ __typename: 'CheckRun', name: 'required-guards', conclusion: 'SUCCESS' }],
    branchProtection: { requiredContexts: [GATE] } },
  { enabled: true, strictNonBlockingRemediation: true, eligibility: { riskClasses: ['low'] } },
  { env: { ADV_GATE_STATUS_CONTEXT: GATE }, hamTerminalRemediation: evidence,
    hamTerminalRemediationGroundTruth: { commit, auditComment,
      range: { verified: true, reviewedHead: HEAD, currentHead: HEAD, baseSha: HEAD, commits: [] } } });
  return { result, auditComment, commit };
}

test('REVIEWGUARD-01: documentation-only PR closes in strict mode with policy audit and no operator decision', t => {
  const policy = runPolicyCli(t, review);
  assert.equal(policy.resolved.length, 1);
  assert.match(policy.instructions, /do not raise an operator decision/);
  assert.deepEqual(policy.remaining, []);
  assert.deepEqual(policy.blocking, []);
  assert.ok(close(review, policy).result.reasons.includes('non-blocking-findings-present'));
  const filtered = filterGuardForbiddenFindings(review, guards, { log: {} });
  const { result, auditComment, commit } = close(filtered, policy);
  assert.equal(result.eligible, true, JSON.stringify(result.reasons));
  assert.deepEqual(result.reasons, []);
  assert.ok(auditComment.body.split('\n').includes('Resolved-By-Policy: guard:Reject generated catalog edits forbids docs/CATALOG.md'));
  assert.deepEqual(commit.changedFiles, ['docs/reports/new-report.md']);
  assert.deepEqual(parseNonBlockingFindingsSection(filtered), []);
});

test('REVIEWGUARD-01: a non-forbidden change still requires remediation alongside the policy resolution', t => {
  const normal = card.replaceAll('Missing generated catalog', 'Broken document link').replaceAll('docs/CATALOG.md', 'docs/guide.md');
  const body = review.replace(card, card + '\n' + normal);
  const policy = runPolicyCli(t, body);
  assert.equal(policy.resolved.length, 1);
  assert.deepEqual(policy.remaining.map(finding => finding.title), ['Broken document link']);
  const { result } = close(body, policy);
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('non-blocking-findings-present'));
  assert.equal(result.trace.hamTerminalRemediation.nonBlockingCoverage.ok, false);
});

test('blocking, unknown and mixed remedies cannot be resolved by this policy', () => {
  const strict = { strictNonBlockingRemediation: true };
  const blocking = review.replace('## Blocking issues\n- None.', `## Blocking issues\n${card}`).replace(`## Non-blocking issues\n${card}`, '## Non-blocking issues\n- None.');
  const policy = resolveGuardForbiddenNonBlocking(blocking, guards, strict);
  assert.equal(policy.resolved.length, 0);
  assert.equal(policy.blocking.length, 1);
  assert.equal(resolveGuardForbiddenNonBlocking('unparseable', guards, strict).remaining, null);
  assert.equal(resolveGuardForbiddenNonBlocking(review, guards, { strictNonBlockingRemediation: false }).resolved.length, 0);
  assert.equal(resolveGuardForbiddenNonBlocking(review.replace('Commit the regenerated', 'Commit and fix the generator for'), guards, strict).resolved.length, 0);
  assert.equal(resolveGuardForbiddenNonBlocking(review.replace(card, card + '\n  - Also fix the guide link.'), guards, strict).resolved.length, 0);
  const differentSource = resolveGuardForbiddenNonBlocking(review.replace('**File:** `docs/CATALOG.md`', '**File:** `docs/reports/new-report.md`'), guards, strict);
  assert.match(differentSource.auditDetails, /docs\/CATALOG\.md is regenerated by automation/);
  assert.doesNotMatch(differentSource.auditDetails, /new-report\.md.*regenerated/);
});
