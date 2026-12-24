// NONSTRICTDOCS-01: under non-strict policy a doc update that mandate 2c makes a
// landing condition is made (`codeRepair: "canonical-docs"`), never deferred, and
// a doc update the closer cannot make stops on one registered, builder-owned
// reason instead of an unregistered code that the watcher retries forever.
// Synthetic fixtures only.
import './helpers/rate-limit-state-isolation.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { checkHammerEditPlan, isCanonicalDocsPath } from '../src/ama/hammer-edit-plan.mjs';
import { editPlanExitCode } from '../bin/hammer-edit-plan.mjs';
import { amaAllAuthoritativeReviewerLogins } from '../src/ama/reviewer-authority.mjs';
import { DOC_CURRENCY_OWED, HAMMER_STOP_ORIGINS, UNREGISTERED_STOP_CODE, hammerStopOrigin,
  registeredHammerStopOrigin, setUnregisteredStopCodeSink } from '../src/ama/hammer-stop-origin.mjs';
import { classifyCloserOutcome } from '../src/ama/closer-inconclusive-retry.mjs';
import { recordHammerEarlyFailure } from '../src/ama/hammer-terminal-audit.mjs';
import { readAmaAuditEntry } from '../src/ama/audit.mjs';
import { readHammerStopForHead } from '../src/ama/hammer-stop-hold.mjs';
import { retryableAmaCloserDeferralOutcome } from '../src/ama/closer-lease.mjs';

const head = 'a'.repeat(40);
const reviewWith = blocking => ({ commit_id: head, state: 'COMMENTED',
  user: { login: amaAllAuthoritativeReviewerLogins()[0] },
  body: `## Blocking issues\n${blocking}\n## Non-blocking issues
- **Catalog entry is missing**
  - **File:** \`docs/data-model/example.md\`
  - **Lines:** 4
  - **Problem:** The data-model page omits the new column.
## Verdict
${blocking === '- None.' ? 'Comment only' : 'Request changes'}
` });
const zeroBlocking = reviewWith('- None.');
const plan = { reviewedHead: head, kind: 'non-blocking', findingNumber: 1, editKind: 'author-lines',
  path: 'docs/data-model/example.md', startLine: 4, endLine: 4 };
const check = (review, edit, strict = false) =>
  checkHammerEditPlan(review, edit, { strictNonBlockingRemediation: strict });

test('non-strict: a doc-surface advisory without codeRepair still defers (the pre-fix loop trigger)', () => {
  assert.equal(check(zeroBlocking, plan).action, 'defer');
  assert.equal(editPlanExitCode(check(zeroBlocking, plan)), 20);
});

test('non-strict: a required canonical-docs repair cannot be deferred', () => {
  const result = check(zeroBlocking, { ...plan, editKind: 'defer', codeRepair: 'canonical-docs', reason: 'Later.' });
  assert.equal(result.action, 'correct');
  assert.equal(result.reason, 'code-repair-invalid');
});

test('non-strict: a canonical-docs advisory plan on doc surfaces is accepted', () => {
  for (const path of ['docs/data-model/example.md', 'docs/data-model/catalog.d/example.json',
    'docs/architecture/STATE-MACHINES.md', 'modules/example/README.md',
    'modules/example/changes/TICKET-1.md', 'modules/example/example-walkthrough.md',
    'modules/example/state-machines.json', 'modules/example/post-merge-verify.json',
    'docs/changes/TICKET-1.md']) {
    const result = check(zeroBlocking, { ...plan, codeRepair: 'canonical-docs', path });
    assert.equal(result.action, 'allow', `${path}: ${JSON.stringify(result)}`);
    assert.equal(editPlanExitCode(result), 0);
  }
  assert.equal(check(zeroBlocking, { ...plan, codeRepair: 'canonical-docs', editKind: 'additive',
    path: 'docs/data-model/example.md' }).action, 'allow');
});

test('non-strict: a canonical-docs plan on any other path is rejected with the named reason', () => {
  for (const path of ['src/example.mjs', 'templates/hammer-prompt.md', 'prompts/example.md',
    'docs/example.json', '../docs/example.md', '/docs/example.md', 'docs/../src/example.md',
    'docs\\example.md', 'docs//example.md']) {
    const result = check(zeroBlocking, { ...plan, codeRepair: 'canonical-docs', path });
    assert.equal(result.action, 'correct', path);
    assert.equal(result.reason, 'code-repair-invalid', path);
    assert.match(result.message, /canonical documentation surface/);
    assert.equal(editPlanExitCode(result), 21);
  }
  assert.equal(check(zeroBlocking, { ...plan, codeRepair: 'canonical-docs', path: '' }).action, 'correct');
  // An additive plan names no path, so its surface cannot be proven.
  const { path, startLine, endLine, ...pathless } = plan;
  assert.equal(check(zeroBlocking, { ...pathless, editKind: 'additive', codeRepair: 'canonical-docs' }).reason,
    'code-repair-invalid');
  assert.equal(check(zeroBlocking, { ...plan, codeRepair: 'canonical-docs', path: 'src/example.mjs' }).reason,
    'code-repair-invalid');
  assert.equal(isCanonicalDocsPath(undefined), false);
});

test('a clean review authorizes in-scope uncited canonical docs with a named obligation', () => {
  const clean = { ...zeroBlocking, body: '## Blocking issues\n- None.\n## Non-blocking issues\n- None.\n## Verdict\nApproved' };
  const docs = { reviewedHead: head, editKind: 'author-lines', path: plan.path, startLine: 4, endLine: 4,
    codeRepair: 'canonical-docs', documentationObligation: 'schema' };
  assert.equal(editPlanExitCode(check(clean, docs)), 0);
  assert.equal(check(clean, { ...docs, documentationObligation: null }).reason, 'code-repair-invalid');
  assert.equal(check(clean, { ...docs, path: 'src/example.mjs' }).reason, 'code-repair-invalid');
  assert.equal(check(clean, { ...docs, editKind: 'defer' }).reason, 'edit-kind-invalid');
  assert.equal(check(clean, { ...docs, startLine: 0 }).reason, 'edit-location-invalid');
  for (const path of [undefined, '']) {
    const result = check(clean, { ...docs, path });
    assert.equal(result.reason, 'edit-location-invalid');
    assert.equal(editPlanExitCode(result), 21);
  }
});

test('non-strict: required-ci and conflict repairs are unchanged', () => {
  for (const codeRepair of ['required-ci', 'conflict']) {
    assert.equal(check(zeroBlocking, { ...plan, codeRepair, path: 'src/example.mjs' }).action, 'allow');
  }
  assert.equal(check(zeroBlocking, { ...plan, codeRepair: 'unknown', path: 'src/example.mjs' }).action, 'defer');
});

test('strict: plan results are unchanged by canonical-docs', () => {
  for (const path of ['docs/data-model/example.md', 'src/example.mjs']) {
    const base = check(zeroBlocking, { ...plan, path }, true);
    assert.equal(base.action, 'allow');
    assert.deepEqual(check(zeroBlocking, { ...plan, path, codeRepair: 'canonical-docs' }, true), base);
  }
  const defer = check(zeroBlocking, { ...plan, editKind: 'defer', reason: 'Not now.' }, true);
  assert.equal(defer.reason, 'edit-kind-invalid');
  assert.equal(check(reviewWith('- **Real bug**\n  - **File:** `src/a.mjs`\n  - **Lines:** 1\n  - **Problem:** Synthetic.'),
    { ...plan, path: 'src/example.mjs' }).action, 'allow');
});

const REPO = 'synthetic/subject';
const PR = 9;
const LRQ = 'lrq_synthetic-nonstrictdocs-01';
function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'nonstrictdocs-01-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('doc-currency-owed is registered, non-infrastructure and not an inconclusive retry', t => {
  const sink = [];
  t.after(setUnregisteredStopCodeSink(alert => sink.push(alert)));
  assert.equal(DOC_CURRENCY_OWED, 'doc-currency-owed');
  assert.equal(HAMMER_STOP_ORIGINS[DOC_CURRENCY_OWED], 'world');
  assert.equal(registeredHammerStopOrigin(DOC_CURRENCY_OWED), 'world');
  assert.equal(hammerStopOrigin(DOC_CURRENCY_OWED), 'world');
  assert.equal(sink.length, 0, 'a registered code raises no unregistered-code alert');
  const outcome = classifyCloserOutcome({ reason: DOC_CURRENCY_OWED });
  assert.equal(outcome.kind, 'real');
  assert.equal(outcome.origin, 'world');
  // The free-text stop that looped before this ticket is still an infrastructure stop.
  assert.equal(registeredHammerStopOrigin('appendix-b2-docs-required'), null);

  const root = scratch(t);
  const env = { HAM_HQ_ROOT: root, HQ_ROOT: root, HAM_REPO: REPO, HAM_PR_NUMBER: String(PR),
    HAM_TARGET_REMEDIATION_SHA: head, HQ_LAUNCH_REQUEST_ID: LRQ };
  const summary = 'The data-model page lies outside the closer file scope.';
  recordHammerEarlyFailure(DOC_CURRENCY_OWED, { env, headSha: head });
  recordHammerEarlyFailure(DOC_CURRENCY_OWED, { env, headSha: head, final: true, builderHandoff: { summary } });
  const attempt = readAmaAuditEntry(root, REPO, PR, head).attempts.at(-1);
  assert.equal(attempt.reason, DOC_CURRENCY_OWED);
  assert.notEqual(attempt.reason, UNREGISTERED_STOP_CODE);
  assert.equal(attempt.stopOrigin, 'world');
  assert.equal(attempt.outcome, 'failed-without-merge');
  assert.equal(attempt.continuation, undefined, 'no same-head re-drive is named');
  assert.equal(retryableAmaCloserDeferralOutcome(attempt), null);
  assert.match(attempt.next, /As the PR builder, make the documentation update/);
  assert.doesNotMatch(attempt.next, /required check/);
  assert.equal(attempt.missingEvidence.closerSummary, summary);
  const stop = readHammerStopForHead({ hqRoot: root, repo: REPO, prNumber: PR, headSha: head });
  assert.equal(stop.deterministic, true);
  assert.equal(stop.refusal.repairable, true);
});
