import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadEffectiveMergeAuthorityConfig } from '../src/ama/effective-policy.mjs';
import { ensureReviewStateSchema, openReviewStateDb } from '../src/review-state.mjs';
import { composeCloserPrompt } from '../src/ama/dispatch-closer.mjs';
import { amaAllAuthoritativeReviewerLogins, amaAuthoritativeReviewerLoginsForModel, amaReviewerFamilyForLogin } from '../src/ama/reviewer-authority.mjs';
import { parseCommitTrailerValues, parseCommitTrailers } from '../src/ama/ham-provenance.mjs';

test('repeated trailer parser preserves legacy scalar behavior and terminal-block boundaries', () => {
  const citations = ['first', 'second'];
  const message = 'Subject\n\nEvidence: prose\nnot a trailer\n\n' + citations.map((c) => `Evidence: ${c}`).join('\n');
  assert.deepEqual(parseCommitTrailerValues(message).evidence, citations);
  assert.equal(parseCommitTrailers(message).evidence, citations[0]);
});


test('reviewer family lookup follows the authority map, including aliases and bot suffixes', () => {
  for (const login of amaAllAuthoritativeReviewerLogins()) {
    const family = amaReviewerFamilyForLogin(login);
    assert.ok(family);
    assert.equal(amaReviewerFamilyForLogin(`${login}[bot]`), family);
    assert.ok(amaAuthoritativeReviewerLoginsForModel(family).includes(login));
  }
  for (const login of [null, '', 'author', 'lacey-unknown-reviewer[bot]']) {
    assert.equal(amaReviewerFamilyForLogin(login), null);
  }
});




test('effective findings policy uses the configured domain even with a global override', (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'ham-policy-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  mkdirSync(join(rootDir, 'domains'));
  writeFileSync(join(rootDir, 'domains/code-pr.json'), JSON.stringify({
    mergeAuthority: { strictNonBlockingRemediation: false },
  }));
  const key = 'roles.adversarial.merge_authority.strict_non_blocking_remediation';
  for (const source of ['module:config.yaml', 'env:TEST_POLICY']) {
    const cfg = loadEffectiveMergeAuthorityConfig({ rootDir, loadConfigImpl: ({ modulePaths }) => {
      assert.deepEqual(modulePaths, [join(rootDir, 'config.yaml')]);
      return { sources: { [key]: source }, getMergeAuthorityConfig: () => ({ strictNonBlockingRemediation: true }) };
    } });
    assert.equal(cfg.strictNonBlockingRemediation, false);
  }
});
test('hammer prompt renders both effective strict policy values', () => {
  for (const strictNonBlockingRemediation of [true, false]) {
    assert.equal(composeCloserPrompt({ templateBody: 'policy=<<STRICT_NON_BLOCKING_REMEDIATION>>',
      strictNonBlockingRemediation }), `policy=${strictNonBlockingRemediation}`);
  }
});
