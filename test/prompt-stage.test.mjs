import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  loadStagePrompt,
  REVIEW_EVIDENCE_GUIDANCE,
  pickReviewerStage,
  pickRemediatorStage,
} from '../src/kernel/prompt-stage.mjs';
import { buildReviewerPromptPrefix } from '../src/reviewer.mjs';
import { buildRemediationPrompt } from '../src/remediation-prompt-builder.mjs';
import { splitHammerPrompt } from '../src/hammer-procedure.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const declarationScope = /An existing `state-machines\.json` may be refreshed when its base names an in-scope producer still changed in the PR\.\nThe publisher can also admit the existing paired index at `docs\/architecture\/STATE-MACHINES\.md`\./u;

function readPrompt(...parts) {
  const prompt = readFileSync(join(ROOT, 'prompts', ...parts), 'utf8').trim();
  return parts.at(-1).startsWith('reviewer.')
    ? `${prompt}\n\n${REVIEW_EVIDENCE_GUIDANCE}\n\n${readFileSync(join(ROOT, 'prompts/shared/simplicity-and-cost.md'), 'utf8').trim()}` : prompt;
}

function renderReviewerViaStage(args) {
  const stage = pickReviewerStage(args);
  return {
    stage,
    prompt: loadStagePrompt({
      rootDir: ROOT,
      promptSet: 'code-pr',
      actor: 'reviewer',
      stage,
    }),
  };
}

function renderRemediatorViaStage(args) {
  const stage = pickRemediatorStage(args);
  return {
    stage,
    prompt: loadStagePrompt({
      rootDir: ROOT,
      promptSet: 'code-pr',
      actor: 'remediator',
      stage,
    }),
  };
}

test('reviewer initial review uses first for every normal remediation budget', () => {
  for (const maxRemediationRounds of [1, 2, 3]) {
    const rendered = renderReviewerViaStage({
      reviewAttemptNumber: 1,
      completedRemediationRounds: 0,
      maxRemediationRounds,
    });

    assert.equal(rendered.stage, 'first');
    assert.equal(rendered.prompt, readPrompt('code-pr', 'reviewer.first.md'));
  }
});

test('reviewer middle rereview uses the focused middle prompt', () => {
  const rendered = renderReviewerViaStage({
    reviewAttemptNumber: 2,
    completedRemediationRounds: 1,
    maxRemediationRounds: 3,
  });

  assert.equal(rendered.stage, 'middle');
  assert.notEqual(rendered.prompt, readPrompt('code-pr', 'reviewer.first.md'));
  assert.match(rendered.prompt, /This is a re-review after a remediation round/);
});

test('reviewer prompts default stale-doc findings to doc updates, not rollbacks', () => {
  for (const stage of ['first', 'middle', 'last']) {
    const prompt = loadStagePrompt({
      rootDir: ROOT,
      promptSet: 'code-pr',
      actor: 'reviewer',
      stage,
    });

    assert.match(prompt, /assume the operator intentionally drove that new behavior/);
    assert.match(prompt, /Do not recommend rolling code back merely because an existing spec/);
    assert.match(prompt, /the recommended fix is to update the governing spec\/runbook\/prompt/);
  }
});

test('reviewer prompts scope session-ledger portability guidance to multi-backend read paths', () => {
  for (const stage of ['first', 'middle', 'last']) {
    const prompt = loadStagePrompt({
      rootDir: ROOT,
      promptSet: 'code-pr',
      actor: 'reviewer',
      stage,
    });

    assert.match(prompt, /Session-ledger read paths that can resolve to either backend must stay backend-agnostic/);
    assert.match(prompt, /When reviewing ledger read paths that can resolve to either backend/);
    assert.match(prompt, /SQLite-specific introspection inside SQLite-only branches and SQLite migration guards/);
    assert.doesNotMatch(prompt, /When reviewing ledger changes, do not accept SQLite-only path heuristics/);
  }
});

test('reviewer prompts check data-model and module explainer doc currency', () => {
  for (const stage of ['first', 'middle', 'last']) {
    const prompt = loadStagePrompt({
      rootDir: ROOT,
      promptSet: 'code-pr',
      actor: 'reviewer',
      stage,
    });

    assert.match(prompt, /Canonical documentation currency check/);
    assert.match(prompt, /docs\/data-model\/NN-\*\.md/);
    assert.match(prompt, /Source of truth:/);
    assert.match(prompt, /docs\/data-model\/catalog\.json/);
    assert.match(prompt, /modules\/<name>\/<name>-walkthrough\.md/);
    assert.match(prompt, /<module dir>\/changes\/<TICKET-ID>\.md/);
    assert.match(prompt, /needed in-place/);
    assert.match(prompt, /walkthrough need not\s+change when its existing text needs no correction/);
    assert.match(prompt, /non-blocking style note, never a blocking finding/);
    assert.match(prompt, /This adds no blocking condition/);
    assert.match(prompt, /stale data-model docs are contract drift, not a nit/);
    assert.match(prompt, /skipped superproject-doc obligation/);
  }
});

test('reviewer partial or invalid context defaults to first unless mid-cycle is proven', () => {
  assert.equal(pickReviewerStage({ maxRemediationRounds: 2 }), 'first');
  assert.equal(pickReviewerStage({ reviewAttemptNumber: 3, maxRemediationRounds: 2 }), 'first');
  assert.equal(pickReviewerStage({ reviewAttemptNumber: 2, completedRemediationRounds: 1 }), 'middle');
  assert.equal(pickReviewerStage({ completedRemediationRounds: 1, maxRemediationRounds: 3 }), 'middle');
});

test('reviewer final review uses the staged final prompt', () => {
  for (const fixture of [
    { reviewAttemptNumber: 2, completedRemediationRounds: 1, maxRemediationRounds: 1 },
    { reviewAttemptNumber: 4, completedRemediationRounds: 3, maxRemediationRounds: 3 },
    { reviewAttemptNumber: 5, completedRemediationRounds: 4, maxRemediationRounds: 3 },
  ]) {
    const rendered = renderReviewerViaStage(fixture);

    assert.equal(rendered.stage, 'last');
    assert.equal(rendered.prompt, readPrompt('code-pr', 'reviewer.last.md'));
    assert.equal(buildReviewerPromptPrefix({ stage: rendered.stage }), rendered.prompt);
  }
});

test('pickReviewerStage throws when called without usable review context', () => {
  assert.throws(() => pickReviewerStage(), /requires review attempt context/);
});

test('medium-class reviewer budget does not collapse first and last', () => {
  assert.equal(
    pickReviewerStage({
      reviewAttemptNumber: 1,
      completedRemediationRounds: 0,
      maxRemediationRounds: 1,
    }),
    'first',
  );
  assert.equal(
    pickReviewerStage({
      reviewAttemptNumber: 2,
      completedRemediationRounds: 1,
      maxRemediationRounds: 1,
    }),
    'last',
  );
});

test('remediator stages select first, middle, and last by remediation round', () => {
  assert.equal(pickRemediatorStage({ remediationRound: 1, maxRemediationRounds: 3 }), 'first');
  assert.equal(pickRemediatorStage({ remediationRound: 2, maxRemediationRounds: 3 }), 'middle');
  assert.equal(pickRemediatorStage({ remediationRound: 3, maxRemediationRounds: 3 }), 'last');
  assert.equal(pickRemediatorStage({ remediationRound: 1, maxRemediationRounds: 1 }), 'last');
  assert.equal(pickRemediatorStage({ remediationRound: 2, maxRemediationRounds: 2 }), 'last');

  const first = renderRemediatorViaStage({ remediationRound: 1, maxRemediationRounds: 3 });
  const middle = renderRemediatorViaStage({ remediationRound: 2, maxRemediationRounds: 3 });
  const last = renderRemediatorViaStage({ remediationRound: 3, maxRemediationRounds: 3 });
  const singleRound = renderRemediatorViaStage({ remediationRound: 1, maxRemediationRounds: 1 });

  assert.equal(first.prompt, readPrompt('code-pr', 'remediator.first.md'));
  assert.notEqual(middle.prompt, readPrompt('code-pr', 'remediator.first.md'));
  assert.match(middle.prompt, /This is a follow-up remediation round/);
  assert.notEqual(last.prompt, readPrompt('code-pr', 'remediator.first.md'));
  assert.match(last.prompt, /This is the last remediation round available/);
  assert.equal(singleRound.prompt, readPrompt('code-pr', 'remediator.last.md'));
});

test('remediator invalid or partial context falls back to first instead of silently selecting middle', () => {
  assert.equal(pickRemediatorStage({}), 'first');
  assert.equal(pickRemediatorStage({ remediationRound: 0, maxRemediationRounds: 3 }), 'first');
  assert.equal(pickRemediatorStage({ maxRemediationRounds: 3 }), 'first');
});

test('every rendered code-PR remediation stage leaves platform-only test execution to CI', () => {
  const job = {
    jobId: 'fixture-job', repo: 'fixture-owner/fixture-repo', prNumber: 1,
    baseBranch: 'main', reviewerModel: 'fixture', reviewBody: '## Verdict\nRequest changes',
  };
  const rules = [0, 1, 2].map(currentRound => {
    const prompt = buildRemediationPrompt({
      ...job, remediationPlan: { maxRounds: 3, currentRound },
    }, {
      remediationReplyPath: '/tmp/fixture/dispatch/remediation-replies/fixture-launch/remediation-reply.json',
      hqRoot: '/tmp/fixture',
      launchRequestId: 'fixture-launch',
    });
    assert.equal(prompt.includes('This is a follow-up remediation round'), currentRound === 1);
    assert.equal(prompt.includes('This is the last remediation round available'), currentRound === 2);
    const rule = prompt.match(/^## Validation and wait discipline \(Codex and Claude\)\n\n([^\n]+(?:\n[^\n]+)*)/mu)?.[1];
    assert.match(rule, /Do not start containers or virtual machines or use Docker, Colima, Lima, or any other container-engine socket or CLI/u);
    assert.match(rule, /build or type-check for the target platform/u);
    assert.match(rule, /`GOOS=linux go vet \.\/\.\.\.` or `GOOS=linux go build \.\/\.\.\.`, and `GOOS=linux go test -c -o \/dev\/null \.\/path\/to\/pkg` for each affected package to compile tests without running them/u);
    assert.match(rule, /Use equivalent commands for other languages\. Leave platform-only test execution to the PR's CI/u);
    assert.match(rule, /In your remediation reply, list the platform-only tests you compiled but did not run/u);
    assert.ok(rule.split('\n').length <= 8);
    return rule;
  });
  assert.equal(rules[1], rules[0]);
  assert.equal(rules[2], rules[0]);
});

test('Hammer declares remediation file scope before its operating steps', () => {
  const prompt = readFileSync(join(ROOT, 'templates', 'hammer-prompt.md'), 'utf8');
  assert.match(prompt, /^## Remediation file scope\n\nPrefer paths in the original base-to-head PR diff[\s\S]+?\n## Operating core/mu);
  assert.match(prompt, /Change other ordinary repair paths when needed/u);
  assert.match(prompt, /List any additional changes or proposed follow-up fixes under \*\*Follow-ups\*\* with a one-line reason/u);
  assert.match(prompt, /Workflow and CI gate changes remain operator-only/u);
  assert.doesNotMatch(prompt, /scope-mode|remediation-scope-check\.mjs/u);
  const rendered = splitHammerPrompt(prompt).prompt;
  const scopeSection = rendered.match(/^## Remediation file scope\n[^#]*/mu)?.[0];
  assert.match(scopeSection, new RegExp(`^## Remediation file scope\\n\\nPrefer paths[^\\n]*\\n${declarationScope.source}`, 'u'));
});

test('remediation prompt explains when a declaration can be refreshed', () => {
  const job = {
    jobId: 'fixture-job', repo: 'fixture-owner/fixture-repo', prNumber: 1,
    baseBranch: 'main', reviewerModel: 'fixture', reviewBody: '## Verdict\nRequest changes',
  };
  for (const template of [undefined, 'Custom remediation instructions.', `## Remediation file scope

Change only reviewed files.
List follow-ups separately.

Other custom instructions.`]) {
    const prompt = buildRemediationPrompt(job, {
      template,
      remediationReplyPath: '/tmp/fixture/dispatch/remediation-replies/fixture-launch/remediation-reply.json',
      hqRoot: '/tmp/fixture',
      launchRequestId: 'fixture-launch',
    });
    assert.equal([...prompt.matchAll(/^## Remediation file scope$/gmu)].length, 1);
    const scopeSection = prompt.match(/^## Remediation file scope\n[^#]*/mu)?.[0];
    assert.match(scopeSection, new RegExp(`^## Remediation file scope\\n+(?:Prefer (?:files|paths)|Change only)[^\\n]*(?:\\n[^\\n]+)*\\n\\n${declarationScope.source}`, 'u'));
    if (template?.startsWith('##')) {
      assert.match(scopeSection, new RegExp(`List follow-ups separately\\.\\n\\n${declarationScope.source}`, 'u'));
    }
  }
});

test('remediator prompts apply the path scope to data-model and module documentation', () => {
  for (const stage of ['first', 'middle', 'last']) {
    const prompt = loadStagePrompt({
      rootDir: ROOT,
      promptSet: 'code-pr',
      actor: 'remediator',
      stage,
    });

    assert.match(prompt, /Canonical doc-currency scope/);
    assert.match(prompt, /original base-to-head PR diff, exact paths cited in\s+the final review body/u);
    assert.match(prompt, /existing base-branch test or fixture files named by a failing required check/u);
    assert.match(prompt, /`followUps\[\]` in the remediation reply/);
    assert.match(prompt, /Apply doc-currency corrections within the remediation file scope/);
    assert.match(prompt, /docs\/data-model\/NN-\*\.md/);
    assert.match(prompt, /Source of truth:/);
    assert.match(prompt, /docs\/data-model\/catalog\.json/);
    assert.match(prompt, /If\s+`scripts\/validate-data-model-catalog\.mjs`\s+exists/);
    assert.match(prompt, /node scripts\/validate-data-model-catalog\.mjs/);
    assert.match(prompt, /do not treat that absence as a failing\s+check by itself/);
    assert.match(prompt, /modules\/<name>\/<name>-walkthrough\.md/);
    assert.match(prompt, /<module dir>\/changes\/<TICKET-ID>\.md/);
    assert.match(prompt, /needed in-place/);
    assert.match(prompt, /walkthrough need not\s+change when its existing text needs no correction/);
    assert.match(prompt, /non-blocking style note, never a blocking finding/);
    assert.match(prompt, /This adds no blocking condition/);
    assert.match(prompt, /skipped superproject-doc obligation/);
  }
});

test('loadStagePrompt reads shared reviewer guidance from the supplied root', (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'prompt-stage-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  mkdirSync(join(rootDir, 'prompts', 'fixture'), { recursive: true });
  mkdirSync(join(rootDir, 'prompts', 'shared'));
  writeFileSync(join(rootDir, 'prompts', 'shared', 'simplicity-and-cost.md'), ' Fixture guidance.\n');
  for (const stage of ['first', 'middle', 'last']) {
    writeFileSync(join(rootDir, 'prompts', 'fixture', `reviewer.${stage}.md`), ` Fixture ${stage}.\n`);
    assert.equal(loadStagePrompt({ rootDir, promptSet: 'fixture', actor: 'reviewer', stage }),
      `Fixture ${stage}.\n\n${REVIEW_EVIDENCE_GUIDANCE}\n\nFixture guidance.`);
  }
  rmSync(join(rootDir, 'prompts', 'shared'), { recursive: true });
  assert.throws(() => loadStagePrompt({ rootDir, promptSet: 'fixture', actor: 'reviewer', stage: 'first' }),
    { code: 'ENOENT' }, 'a missing custom fragment must not silently use package guidance');
  writeFileSync(join(rootDir, 'prompts', 'fixture', 'remediator.first.md'), ' Fixture remediation.\n');
  assert.equal(loadStagePrompt({ rootDir, promptSet: 'fixture', actor: 'remediator', stage: 'first' }),
    'Fixture remediation.');
});

test('loadStagePrompt rejects unsafe prompt path segments', () => {
  assert.throws(
    () => loadStagePrompt({ rootDir: ROOT, promptSet: '../escape', actor: 'reviewer', stage: 'first' }),
    /promptSet must match/,
  );
  assert.throws(
    () => loadStagePrompt({ rootDir: ROOT, promptSet: 'code-pr', actor: '../escape', stage: 'first' }),
    /actor must match/,
  );
});
