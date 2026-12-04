import './helpers/dispatch-read-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main, editPlanExitCode } from '../bin/hammer-edit-plan.mjs';
import { checkHammerEditPlan } from '../src/ama/hammer-edit-plan.mjs';
import { amaAllAuthoritativeReviewerLogins } from '../src/ama/reviewer-authority.mjs';

const head = 'a'.repeat(40);
const review = {
  commit_id: head, state: 'CHANGES_REQUESTED',
  user: { login: amaAllAuthoritativeReviewerLogins()[0] },
  body: `## Blocking issues
- **Required correction**
  - **File:** \`src/example.mjs\`
  - **Lines:** 2-4, 8; src/other.mjs:10-12
  - **Problem:** Correct the synthetic example.
- **Separate correction**
  - **File:** \`src/example.mjs\`
  - **Lines:** 5-7
  - **Problem:** Correct a separate region.
## Non-blocking issues
- **Suggested correction**
  - **File:** \`src/example.mjs\`
  - **Lines:** 2-4, 8; src/other.mjs:10-12
  - **Problem:** Simplify the synthetic example.
## Verdict
Request changes
`,
};
const plan = { reviewedHead: head, kind: 'blocking', findingNumber: 1,
  editKind: 'author-lines', path: 'src/example.mjs', startLine: 5, endLine: 7 };
test('CLI accepts a cited author-line edit outside the finding coordinates for independent review', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hameditplan04-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const planFile = join(rootDir, 'plan.json');
  const dependencies = {
    rootDir, env: { HAM_REVIEWED_SHA: head }, readReviewImpl: async () => review,
    loadPolicy: () => ({ strictNonBlockingRemediation: true }),
    captureImpl: () => assert.fail('valid plan must not capture findings'),
  };
  for (const kind of ['blocking', 'non-blocking']) {
    const input = JSON.stringify({ ...plan, kind });
    writeFileSync(planFile, input);
    const result = await main(['sample/service', '7', '1', planFile], dependencies);
    assert.deepEqual(result, { action: 'allow', reason: 'in-place-repair' });
    assert.equal(editPlanExitCode(result), 0);
    assert.equal(readFileSync(planFile, 'utf8'), input);
  }
});

test('out-of-range author-lines still require a trusted review, valid citation and applicable policy', () => {
  for (const strictNonBlockingRemediation of [false, true]) {
    for (const kind of ['blocking', 'non-blocking', 'unknown', undefined]) {
      for (const findingNumber of [1, 99, undefined]) {
        for (const requiredCiRepair of [false, true, undefined]) {
          for (const candidateReview of [review,
            { ...review, user: { login: 'synthetic-author' } },
            { ...review, commit_id: 'b'.repeat(40) },
            { ...review, body: review.body.replaceAll('2-4, 8; src/other.mjs:10-12', 'unknown') },
          ]) {
            const result = checkHammerEditPlan(candidateReview,
              { ...plan, kind, findingNumber, requiredCiRepair }, { strictNonBlockingRemediation });
            if (candidateReview.commit_id !== head || candidateReview.user !== review.user) {
              assert.equal(result.action, 'stop');
            } else if (kind === undefined && findingNumber === undefined && requiredCiRepair === true) {
              assert.equal(result.action, 'correct');
              assert.equal(result.reason, 'edit-kind-invalid');
            } else if (kind === 'unknown' || kind === undefined || findingNumber !== 1) {
              assert.equal(result.action, 'correct');
            } else if (requiredCiRepair) {
              assert.equal(result.action, 'correct');
              assert.equal(result.reason, 'edit-kind-invalid');
            } else if (kind === 'non-blocking' && !strictNonBlockingRemediation) {
              assert.equal(result.action, 'defer');
            } else {
              assert.deepEqual(result, { action: 'allow', reason: 'in-place-repair' });
            }
          }
        }
      }
    }
  }
});

test('hammer retains its one-correction budget for invalid plans', () => {
  const template = readFileSync(new URL('../templates/hammer-prompt.md', import.meta.url), 'utf8');
  assert.match(template, /Second refusal exits 1\. Never retry policy refusals/);
});
