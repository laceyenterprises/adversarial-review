import './helpers/registry-session-fixture.mjs';
import './helpers/dispatch-files-preload.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertPublicSafeReview } from '../src/public-hygiene.mjs';
import { renderReviewWithoutQuotedPublicText } from '../src/review-comment-body.mjs';
import { __test__ } from '../src/reviewer.mjs';

const repo = 'example-org/example-repo';
const TOKEN = 'synthetic_identifier';
const SECOND = 'second_synthetic_token';
const publicContent = {
  diff: [
    'diff --git a/docs/note.md b/docs/note.md',
    '--- a/docs/note.md',
    '+++ b/docs/note.md',
    '@@ -1 +1,2 @@',
    ` context line`,
    `+The note mentions \`${TOKEN}\` and "quoted sentence from the note".`,
    `-removed text with ${SECOND}`,
  ].join('\n'),
  title: 'Synthetic title',
  body: 'Synthetic PR description sentence.',
};

const review = (problem, extra = '') => [
  '## Adversarial Review — Example (automated)',
  '',
  '## Summary',
  'Synthetic summary.',
  '',
  '## Blocking issues',
  '- None.',
  '',
  '## Non-blocking issues',
  '- **Synthetic finding title**',
  '  - **File:** docs/note.md',
  '  - **Lines:** 2',
  `  - **Problem:** ${problem}`,
  '  - **Why it matters:** Synthetic reason.',
  '  - **Recommended fix:** Synthetic fix.',
  extra,
  '',
  '## Verdict',
  'Comment only',
].join('\n');

// Stub scanner: flags the first line holding a synthetic private token.
function stubScanner(tokens, scans = []) {
  return async (_command, args) => {
    const { readFile } = await import('node:fs/promises');
    const text = await readFile(args[5], 'utf8');
    scans.push(text);
    const line = text.split('\n').findIndex(value => tokens.some(token => value.includes(token)));
    if (line < 0) return { stdout: '{"status":"clean"}' };
    throw Object.assign(new Error('scanner hit'), {
      code: 1, stdout: JSON.stringify({ status: 'hit', kind: 'text', line: line + 1, rule: 1 }),
    });
  };
}

async function run(reviewBody, tokens, content = publicContent) {
  const logs = [];
  const errors = [];
  const holds = [];
  const scans = [];
  const options = {
    repo, prNumber: 7, headSha: 'abc123', reviewBody, publicContent: content,
    getConfigImpl: () => [repo],
    execFileImpl: stubScanner(tokens, scans),
    deliverAlertImpl: async () => {},
    onHold: hold => holds.push(hold),
    log: { log: value => logs.push(value), error: value => errors.push(value) },
  };
  let published;
  let held;
  try {
    published = await assertPublicSafeReview(options);
  } catch (error) {
    held = error;
  }
  return { published, held, logs, errors, holds, scans };
}

test('a quote of the PR diff is reworded to a pointer and published with findings intact', async () => {
  const body = review(`The note says \`${TOKEN}\` which is wrong.`);
  const { published, held, logs, holds } = await run(body, [TOKEN]);
  assert.equal(held, undefined);
  assert.equal(holds.length, 0);
  assert.ok(!published.includes(TOKEN));
  assert.ok(published.includes('- **Synthetic finding title**'));
  assert.ok(published.includes('  - **File:** docs/note.md'));
  assert.ok(published.includes('  - **Lines:** 2'));
  assert.ok(published.includes('The note says the quoted text in docs/note.md lines 2 which is wrong.'));
  assert.ok(published.endsWith('## Verdict\nComment only'));
  assert.equal(published.split('\n').length, body.split('\n').length);
  assert.deepEqual(JSON.parse(logs.find(value => value.includes('public_hygiene_reworded'))), {
    event: 'reviewer.public_hygiene_reworded', repo, prNumber: 7, headSha: 'abc123', line: 13, spans: 1,
  });
  assert.ok(!logs.join('').includes(TOKEN));
});

test('double-quoted and curly-quoted spans from the PR body are reworded', async () => {
  const content = { ...publicContent, body: `Mentions ${TOKEN} here.` };
  for (const quote of [`"${TOKEN}"`, `“${TOKEN}”`]) {
    const { published, held } = await run(review(`It says ${quote}.`), [TOKEN], content);
    assert.equal(held, undefined);
    assert.ok(published.includes('It says the quoted text in docs/note.md lines 2.')
      || published.includes('It says the text quoted from the PR description.'));
  }
  const fromDescription = await run(review(`It says "${TOKEN}".`), [TOKEN],
    { diff: '', title: '', body: `Mentions ${TOKEN} here.` });
  assert.ok(fromDescription.published.includes('It says the text quoted from the PR description.'));
});

test('a quote that is not in the diff, title or body is held as today', async () => {
  const { published, held, holds } = await run(review(`It says \`${TOKEN}\`.`), [TOKEN],
    { diff: '+unrelated', title: 'Title', body: 'Body' });
  assert.equal(published, undefined);
  assert.equal(held.code, 'PUBLIC_HYGIENE_HOLD');
  assert.equal(held.hold.recoveryReason, 'safe-rendering-unproven');
  assert.equal(holds.length, 1);
  assert.ok(holds[0].reviewBody.includes(TOKEN));
});

test('no public content means no rewording', async () => {
  const { published, held } = await run(review(`It says \`${TOKEN}\`.`), [TOKEN], null);
  assert.equal(published, undefined);
  assert.equal(held.code, 'PUBLIC_HYGIENE_HOLD');
});

test('hits in code fences, File/Lines bullets, titles and verdict are not reworded', async () => {
  const cases = [
    review('Synthetic problem.', `\`\`\`\n${TOKEN}\n\`\`\``),
    review('Synthetic problem.').replace('docs/note.md', `docs/${TOKEN}.md`),
    review('Synthetic problem.').replace('Synthetic finding title', `Title \`${TOKEN}\``),
    review('Synthetic problem.').replace('Comment only', `Comment only \`${TOKEN}\``),
  ];
  for (const body of cases) {
    const { published, held } = await run(body, [TOKEN]);
    assert.equal(published, undefined);
    assert.equal(held.code, 'PUBLIC_HYGIENE_HOLD');
    assert.equal(renderReviewWithoutQuotedPublicText(body, held.hold.line, publicContent).replaced, 0);
  }
});

test('a hit in a Blocking-section finding and in other prose labels is reworded; summary prose is not', async () => {
  const blocking = review('Synthetic problem.').replace('## Blocking issues\n- None.', [
    '## Blocking issues', '- **Blocking title**', '  - **File:** docs/note.md', '  - **Lines:** 2',
    `  - **Why it matters:** quotes \`${TOKEN}\`.`,
  ].join('\n'));
  assert.equal((await run(blocking, [TOKEN])).held, undefined);
  const summary = review('Synthetic problem.').replace('Synthetic summary.', `Summary \`${TOKEN}\``);
  assert.equal((await run(summary, [TOKEN])).held?.code, 'PUBLIC_HYGIENE_HOLD');
});

test('a reworded body the scanner still flags is held, never published', async () => {
  const body = review(`It says \`${TOKEN}\` and also ${SECOND}.`);
  const { published, held, scans, holds } = await run(body, [TOKEN, SECOND]);
  assert.equal(published, undefined);
  assert.equal(held.code, 'PUBLIC_HYGIENE_HOLD');
  assert.equal(held.hold.recoveryReason, 'safe-rendering-unproven');
  assert.equal(scans.length, 2);
  assert.ok(!scans[1].includes(TOKEN));
  assert.equal(holds[0].reviewBody, body);
});

test('an inconclusive rescan of the reworded body holds as an unconfirmed scan', async () => {
  let calls = 0;
  const base = stubScanner([TOKEN]);
  const execFileImpl = async (...args) => {
    calls += 1;
    if (calls === 2) return { stdout: 'not json' };
    return base(...args);
  };
  const logs = [];
  await assert.rejects(assertPublicSafeReview({
    repo, prNumber: 7, reviewBody: review(`It says \`${TOKEN}\`.`), publicContent,
    getConfigImpl: () => [repo], execFileImpl, deliverAlertImpl: async () => {},
    log: { log: value => logs.push(value), error: value => logs.push(value) },
  }), error => error.hold.recoveryReason === 'clean-scan-unconfirmed');
  assert.ok(!logs.join('').includes('public_hygiene_reworded'));
});

test('the reviewer post path publishes the reworded body for the exact head', async () => {
  const rootDir = mkdtempSync(join(tmpdir(), 'review-reword-'));
  mkdirSync(join(rootDir, 'data'), { recursive: true });
  const posted = [];
  const attestations = [];
  const body = review(`The note says \`${TOKEN}\`.`);
  try {
    const previous = process.env.GH_CODEX_REVIEWER_TOKEN;
    process.env.GH_CODEX_REVIEWER_TOKEN = 'synthetic-token';
    try {
      await __test__.postGitHubReviewWithCapture({
        rootDir, repo: 'laceyenterprises/demo', prNumber: 7, attemptNumber: 1, reviewerModel: 'codex',
        reviewerHeadSha: 'abcdef1234567890', currentHeadSha: 'abcdef1234567890',
        reviewBody: body, botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN', passKind: 'rereview',
        hygieneOptions: {
          getConfigImpl: () => ['laceyenterprises/demo'], execFileImpl: stubScanner([TOKEN]), deliverAlertImpl: async () => {},
          publicContent,
        },
        execFileImpl: async (_command, _args, options = {}) => {
          if (options.input) posted.push(JSON.parse(options.input));
          return { stdout: JSON.stringify({ id: 1, commit_id: 'abcdef1234567890' }) };
        },
        prepareReviewWrite: async () => {},
        emitReviewedAttestationImpl: async (attestation) => attestations.push(attestation),
        log: { log() {}, error() {}, warn() {} },
      });
    } finally {
      if (previous === undefined) delete process.env.GH_CODEX_REVIEWER_TOKEN;
      else process.env.GH_CODEX_REVIEWER_TOKEN = previous;
    }
    assert.equal(posted.length, 1);
    assert.equal(posted[0].commit_id, 'abcdef1234567890');
    assert.ok(!posted[0].body.includes(TOKEN));
    assert.ok(posted[0].body.includes('the quoted text in docs/note.md lines 2'));
    assert.equal(attestations[0].headSha, 'abcdef1234567890');
    assert.ok(readFileSync(new URL('../src/reviewer.mjs', import.meta.url), 'utf8')
      .includes('hygieneOptions: { publicContent: { diff, title: prContext?.title, body: prContext?.body } }'));
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});
