import './helpers/registry-session-fixture.mjs';
import './helpers/dispatch-files-preload.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertPublicSafeReview } from '../src/public-hygiene.mjs';
import { findReviewPublicQuoteSpans } from '../src/review-comment-body.mjs';
import { __test__ } from '../src/reviewer.mjs';
import { spawnReviewer } from './helpers/reviewer-quota-fixture.mjs';

const repo = 'example-org/example-repo';
const TOKEN = 'synthetic_identifier';
const SECOND = 'second_synthetic_token';
const publicContent = {
  diff: [
    'diff --git a/docs/note.md b/docs/note.md',
    '--- a/docs/note.md',
    '+++ b/docs/note.md',
    '@@ -1,2 +1,2 @@',
    ' context line',
    `-removed text with ${SECOND}`,
    `+The note mentions \`${TOKEN}\` and \`${SECOND}_expected\`.`,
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
function stubScanner(tokens, scans = [], rule = 1, probeRule = rule) {
  return async (_command, args) => {
    const { readFile } = await import('node:fs/promises');
    const text = await readFile(args[5], 'utf8');
    scans.push(text);
    const line = text.split('\n').findIndex(value => tokens.some(token => value.includes(token)));
    if (line < 0) return { stdout: '{"status":"clean"}' };
    throw Object.assign(new Error('scanner hit'), {
      code: 1, stdout: JSON.stringify({
        status: 'hit', kind: 'text', line: line + 1, rule: scans.length === 2 ? probeRule : rule,
      }),
    });
  };
}

async function run(reviewBody, tokens, content = publicContent, rule = 1, probeRule = rule) {
  const logs = [];
  const errors = [];
  const holds = [];
  const alerts = [];
  const scans = [];
  const options = {
    repo, prNumber: 7, headSha: 'abc123', reviewBody, publicContent: content,
    getConfigImpl: () => [repo],
    execFileImpl: stubScanner(tokens, scans, rule, probeRule),
    deliverAlertImpl: async (message, options) => alerts.push({ message, ...options }),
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
  return { published, held, logs, errors, holds, alerts, scans };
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
  assert.match(published, /The note says the text at docs\/note\.md:2 on the added side of the reviewed diff, columns 20–39 which is wrong\./);
  assert.ok(published.endsWith('## Verdict\nComment only'));
  assert.equal(published.split('\n').length, body.split('\n').length);
  assert.deepEqual(JSON.parse(logs.find(value => value.includes('public_hygiene_reworded'))), {
    event: 'reviewer.public_hygiene_reworded', repo, prNumber: 7, headSha: 'abc123', line: 13, spans: 1,
  });
  assert.ok(!logs.join('').includes(TOKEN));
});

test('a single uniquely sourced quote without a scanner rule is held as written', async () => {
  const body = review(`The note says \`${TOKEN}\` which is wrong.`);
  const { published, held, holds, scans } = await run(body, [TOKEN], publicContent, null);
  assert.equal(published, undefined);
  assert.equal(held?.code, 'PUBLIC_HYGIENE_HOLD');
  assert.equal(held.hold.recoveryReason, 'safe-rendering-unproven');
  assert.equal(held.hold.rule, 0);
  assert.equal(holds[0].reviewBody, body);
  assert.deepEqual(scans, [body]);
});

test('double-quoted and curly-quoted spans from the PR body are reworded', async () => {
  const content = { ...publicContent, body: `Mentions ${TOKEN} here.` };
  for (const quote of [`"${TOKEN}"`, `“${TOKEN}”`]) {
    const { published, held } = await run(review(`It says ${quote}.`), [TOKEN], content);
    assert.equal(held, undefined);
    assert.match(published, /It says the text at docs\/note\.md:2 on the added side of the reviewed diff, columns 20–39\./);
  }
  const fromDescription = await run(review(`It says "${TOKEN}".`), [TOKEN],
    { diff: '', title: '', body: `Mentions ${TOKEN} here.` });
  assert.match(fromDescription.published, /It says the text at PR description line 1, columns 10–29\./);
});

test('quote recovery preserves the unflagged operand on the same finding and source line', async () => {
  const expected = `${SECOND}_expected`;
  const body = review(`When the note is read it returns \`${TOKEN}\` where callers require \`${expected}\`.`);
  const { published, held, scans } = await run(body, [TOKEN]);
  assert.equal(held, undefined);
  assert.equal(scans[1], `\`${TOKEN}\`\n\`${expected}\``);
  assert.equal(published, body.replace(`\`${TOKEN}\``,
    'the text at docs/note.md:2 on the added side of the reviewed diff, columns 20–39'));
});

test('multi-quote recovery accepts new scanner rule identifiers and redacts malformed rules', async () => {
  const body = review(`The note returns \`${TOKEN}\` where callers require \`${SECOND}_expected\`.`);
  const { published, held, scans } = await run(body, [TOKEN], publicContent, 'new-scanner-rule');
  assert.equal(held, undefined);
  assert.equal(published, body.replace(`\`${TOKEN}\``,
    'the text at docs/note.md:2 on the added side of the reviewed diff, columns 20–39'));
  assert.equal(scans.length, 3);

  for (const rule of ['', 'unsafe diagnostic: private text', 'x'.repeat(65)]) {
    const rejected = await run(body, [TOKEN], publicContent, rule);
    assert.equal(rejected.held?.code, 'PUBLIC_HYGIENE_HOLD');
    assert.equal(rejected.held.hold.rule, 0);
    assert.equal(rejected.holds[0].reviewBody, body);
    assert.equal(rejected.scans.length, 1);
    if (rule) assert.ok(!rejected.errors.join('').includes(rule));
  }
});

test('an ambiguous quote source holds the original finding without exposing a named rule', async () => {
  const body = review(`The code returns \`${TOKEN}\` where callers expect \`${SECOND}\`.`);
  const rule = 'new-scanner-rule';
  const unique = await run(body, [TOKEN], publicContent, rule);
  assert.equal(unique.held, undefined);
  assert.equal(unique.published, body.replace(`\`${TOKEN}\``,
    'the text at docs/note.md:2 on the added side of the reviewed diff, columns 20–39'));

  const content = { ...publicContent, diff: publicContent.diff.replace(TOKEN, `${TOKEN} ${TOKEN}`) };
  const duplicate = await run(body, [TOKEN], content, rule);
  assert.equal(duplicate.held?.code, 'PUBLIC_HYGIENE_HOLD');
  assert.equal(duplicate.held.hold.rule, 0);
  assert.equal(Object.hasOwn(duplicate.held.hold, 'ruleKey'), false);
  assert.equal(duplicate.holds[0].reviewBody, body);
  assert.deepEqual(duplicate.scans, [body, `\`${TOKEN}\`\n\`${SECOND}\``]);
  assert.equal(duplicate.alerts.length, 1);
  assert.deepEqual(duplicate.alerts[0].payload, duplicate.held.hold);
  assert.ok(!JSON.stringify({
    hold: duplicate.held.hold, holds: duplicate.holds, alerts: duplicate.alerts,
    logs: duplicate.logs, errors: duplicate.errors,
  }).includes(rule));
});

for (const [kind, rule, probeRule] of [['numeric', 1, 2], ['named', 'rule-a', 'rule-b']]) {
  test(`a different ${kind} probe rule keeps the original finding held`, async () => {
    const body = review(`The code returns \`${TOKEN}\` where callers expect \`${SECOND}\`.`);
    const { held, holds, scans } = await run(body, [TOKEN], publicContent, rule, probeRule);
    assert.equal(held?.code, 'PUBLIC_HYGIENE_HOLD');
    assert.equal(holds[0].reviewBody, body);
    assert.deepEqual(scans, [body, `\`${TOKEN}\`\n\`${SECOND}\``]);
  });
}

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
    assert.deepEqual(findReviewPublicQuoteSpans(body, held.hold.line), []);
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
  assert.equal(scans.length, 3);
  assert.ok(!scans[2].includes(TOKEN));
  assert.equal(holds[0].reviewBody, body);
});

test('an inconclusive rescan of the reworded body holds as an unconfirmed scan', async () => {
  let calls = 0;
  const base = stubScanner([TOKEN]);
  const execFileImpl = async (...args) => {
    calls += 1;
    if (calls === 3) return { stdout: 'not json' };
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

for (const scenario of ['quote recovery', 'prose recovery', 'inconclusive prose rescan']) {
  test(`exact-head reviewer publication handles ${scenario}`, async t => {
    const rootDir = mkdtempSync(join(tmpdir(), 'review-reword-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    mkdirSync(join(rootDir, 'data'), { recursive: true });
    const posted = [];
    const attestations = [];
    const scans = [];
    const quoteRecovery = scenario === 'quote recovery';
    const body = quoteRecovery ? review(`The note says \`${TOKEN}\`.`)
      : review(`The router returns \`${HOST}\` where callers require \`/api/v1\`.`);
    const scanner = stubScanner([quoteRecovery ? TOKEN : HOST], scans);
    const previous = process.env.GH_CODEX_REVIEWER_TOKEN;
    process.env.GH_CODEX_REVIEWER_TOKEN = 'synthetic-token';
    t.after(() => {
      if (previous === undefined) delete process.env.GH_CODEX_REVIEWER_TOKEN;
      else process.env.GH_CODEX_REVIEWER_TOKEN = previous;
    });
    const post = __test__.postGitHubReviewWithCapture({
      rootDir, repo: 'laceyenterprises/demo', prNumber: 7, attemptNumber: 1, reviewerModel: 'codex',
      reviewerHeadSha: 'abcdef1234567890', currentHeadSha: 'abcdef1234567890',
      reviewBody: body, botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN', passKind: 'rereview',
      hygieneOptions: {
        getConfigImpl: () => ['laceyenterprises/demo'],
        execFileImpl: async (...args) => {
          const result = await scanner(...args);
          return scenario === 'inconclusive prose rescan' ? { stdout: 'not json' } : result;
        },
        deliverAlertImpl: async () => {},
        publicContent: quoteRecovery ? publicContent : null,
      },
      execFileImpl: async (_command, _args, options = {}) => {
        if (options.input) posted.push(JSON.parse(options.input));
        return { stdout: JSON.stringify({ id: 1, commit_id: 'abcdef1234567890' }) };
      },
      prepareReviewWrite: async () => assert.equal(scans.length, 3),
      emitReviewedAttestationImpl: async (attestation) => attestations.push(attestation),
      log: { log() {}, error() {}, warn() {} },
    });
    if (scenario === 'inconclusive prose rescan') {
      await assert.rejects(post, error => error.hold?.recoveryReason === 'clean-scan-unconfirmed');
      assert.deepEqual(posted, []);
      assert.deepEqual(attestations, []);
      assert.equal(scans.length, 3);
      return;
    }
    await post;
    assert.equal(posted.length, 1);
    assert.equal(posted[0].commit_id, 'abcdef1234567890');
    assert.equal(posted[0].body, scans.at(-1));
    if (quoteRecovery) {
      assert.ok(!posted[0].body.includes(TOKEN));
      assert.ok(posted[0].body.includes('the text at docs/note.md:2 on the added side of the reviewed diff'));
    } else {
      assert.equal(scans[1], `\`${HOST}\`\n\`/api/v1\``);
      assert.equal(posted[0].body, body.replace(`\`${HOST}\``, 'an absolute host path'));
    }
    assert.equal(attestations[0].headSha, 'abcdef1234567890');
  });
}

for (const scenario of ['clean', 'remaining hit', 'moved content head', 'title with unreadable diff']) {
  test(`caller-post custody runs citation and quote recovery for the reviewed head (${scenario})`, async t => {
    const rootDir = mkdtempSync(join(tmpdir(), 'caller-post-reword-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const head = 'a'.repeat(40);
    const base = 'b'.repeat(40);
    const citation = ' (see ticket SYNTHETIC-1)';
    const operand = scenario === 'moved content head' ? HOST : TOKEN;
    const body = review(`The note returns \`${operand}\`${citation}.${scenario === 'remaining hit' ? ` It also says ${SECOND}.` : ''}`);
    const writes = [];
    const captures = [];
    const attestations = [];
    const scans = [];
    const contentReads = [];
    let preparations = 0;
    const botTokenEnv = 'GH_CODEX_REVIEWER_TOKEN';
    const previous = process.env[botTokenEnv];
    process.env[botTokenEnv] = 'synthetic-token';
    t.after(() => {
      if (previous === undefined) delete process.env[botTokenEnv];
      else process.env[botTokenEnv] = previous;
    });
    const result = await spawnReviewer({
      rootDir, repo, prNumber: 7, reviewerModel: 'codex', botTokenEnv,
      reviewerHeadSha: head, reviewAttemptNumber: 1, reviewDbAttemptNumber: 1,
      reviewerSessionUuid: 'caller-post-public-quote',
      fetchPullRequestHeadAndStateImpl: async () => ({ headRefOid: head }),
      readReviewerQuotaDecisionImpl: async () => ({ available: true, state: 'fixture' }),
      readBestReviewerEvidenceTokenUsageImpl: async () => null,
      beginReviewerPassImpl() {}, completeReviewerPassImpl() {},
      reviewerRuntimeAdapterOverride: {
        async spawnReviewer() { return { ok: true, reviewBody: body, reviewBodyDelivery: 'caller-post' }; },
      },
      publicContentExecGhImpl: async ({ args }) => {
        contentReads.push(args);
        if (contentReads.length === 1) return { stdout: JSON.stringify({
          head: { sha: scenario === 'moved content head' ? 'c'.repeat(40) : head }, base: { sha: base },
          title: scenario === 'title with unreadable diff' ? TOKEN : 'Synthetic title',
        }) };
        if (scenario === 'title with unreadable diff') throw new Error('fixture compare unavailable');
        return { stdout: publicContent.diff };
      },
      postGitHubReviewWithCaptureImpl: options => __test__.postGitHubReviewWithCapture({
        ...options, currentHeadSha: head,
        hygieneOptions: { ...options.hygieneOptions, getConfigImpl: () => [repo],
          execFileImpl: stubScanner(['SYNTHETIC-1', operand, SECOND], scans), deliverAlertImpl: async () => {} },
        prepareReviewWrite: async () => { preparations += 1; },
        execFileImpl: async (_command, _args, options) => {
          writes.push(JSON.parse(options.input));
          return { stdout: JSON.stringify({ id: 7, commit_id: head }) };
        },
        captureReviewerBodyAfterPostImpl: async (_root, capture) => captures.push(capture),
        emitReviewedAttestationImpl: async attestation => attestations.push(attestation),
        log: { log() {}, error() {}, warn() {} },
      }),
    });
    assert.deepEqual(contentReads, [
      ['api', `repos/${repo}/pulls/7`],
      ...(scenario === 'moved content head' ? [] : [
        ['api', '-H', 'Accept: application/vnd.github.diff', `repos/${repo}/compare/${base}...${head}`],
      ]),
    ]);
    assert.equal(scans[1], scans[0].replace(citation, ''));
    assert.equal(scans.length, scenario === 'moved content head' ? 2 : 4);
    if (scenario === 'clean' || scenario === 'title with unreadable diff') {
      assert.equal(result.ok, true);
      assert.equal(preparations, 1);
      assert.equal(writes.length, 1);
      assert.equal(writes[0].commit_id, head);
      assert.equal(writes[0].body, scans[3]);
      assert.equal(result.reviewBody, scans[3]);
      assert.equal(captures[0].reviewBody, scans[3]);
      assert.equal(attestations[0].reviewBody, scans[3]);
      assert.equal(attestations[0].headSha, head);
      if (scenario === 'title with unreadable diff') assert.match(scans[3], /PR title line 1, columns 1–20/);
    } else {
      assert.equal(result.ok, false);
      assert.equal(result.failureClass, scenario === 'moved content head' ? 'stale-review-head' : 'public-hygiene-hold');
      assert.equal(preparations, 0);
      assert.deepEqual([writes, captures, attestations], [[], [], []]);
    }
  });
}

const HOST = '/synthetic/host';

test('a flagged bare path is reworded without replacing a single unflagged quote from the PR', async () => {
  const body = review(`The router reads ${HOST}/config where callers expect \`/api/v1\`.`);
  const content = { ...publicContent, body: 'The expected value is /api/v1.' };
  const { published, held } = await run(body, [HOST], content);
  assert.equal(held, undefined);
  assert.equal(published, body.replace(`${HOST}/config`, 'an absolute host path'));
});

test('a rescan checks the source of a quoted path on a second finding line', async () => {
  const body = review(`The note says \`${TOKEN}\`.`)
    .replace('Synthetic reason.', `The trigger is \`${HOST}\`.`);
  const content = { ...publicContent, body: `Reads ${HOST} and ${HOST}.` };
  const { published, held, holds } = await run(body, [TOKEN, HOST], content);
  assert.equal(published, undefined);
  assert.equal(held?.hold.recoveryReason, 'safe-rendering-unproven');
  assert.equal(holds[0].reviewBody, body);
  const unique = await run(body, [TOKEN, HOST], { ...content, body: `Reads ${HOST}.` });
  assert.equal(unique.held, undefined);
  assert.match(unique.published, /The trigger is the text at PR description line 1, columns 7–21\./);
});

test('a reviewer-written absolute path on a Problem line is reworded, rescanned clean and published', async () => {
  const body = review(`The helper canonicalizes \`${HOST}/tmpdir/work\` and later compares /other/dir.`);
  const { published, held, logs, holds, scans } = await run(body, [HOST], null);
  assert.equal(held, undefined);
  assert.equal(holds.length, 0);
  assert.equal(scans.length, 3);
  assert.equal(published, body.replace(`\`${HOST}/tmpdir/work\``, 'an absolute host path'));
  assert.ok(!published.includes(HOST));
  assert.equal(published.split('\n').length, body.split('\n').length);
  for (const kept of ['## Adversarial Review — Example (automated)', '- **Synthetic finding title**',
    '  - **File:** docs/note.md', '  - **Lines:** 2', '  - **Why it matters:** Synthetic reason.']) {
    assert.ok(published.includes(kept));
  }
  assert.ok(published.endsWith('## Verdict\nComment only'));
  assert.deepEqual(JSON.parse(logs.find(value => value.includes('public_hygiene_reworded'))), {
    event: 'reviewer.public_hygiene_reworded', repo, prNumber: 7, headSha: 'abc123',
    kind: 'reviewer-prose', line: 13, spans: 1,
  });
  assert.ok(!logs.join('').includes(HOST));
});

test('prose recovery holds a composite code operand or a quoted path with an ambiguous boundary', async () => {
  for (const operand of [`\`command ${HOST}/file --check\``, `"${HOST}/Project Name/output.log"`,
    `“${HOST}/Project Name/output.log”`, `'${HOST}/Project Name/output.log'`]) {
    const body = review(`Run ${operand} to reproduce the failure.`);
    const { published, held, holds } = await run(body, [HOST], null);
    assert.equal(published, undefined);
    assert.equal(held?.hold.recoveryReason, 'safe-rendering-unproven');
    assert.equal(holds[0].reviewBody, body);
  }
});

test('prose recovery cannot erase a quoted path whose reviewed source is ambiguous', async () => {
  const body = review(`The trigger is \`${HOST}\`.`);
  const content = { diff: '', title: '', body: `Reads ${HOST} and ${HOST}.` };
  const { published, held, holds } = await run(body, [HOST], content);
  assert.equal(published, undefined);
  assert.equal(held?.hold.recoveryReason, 'safe-rendering-unproven');
  assert.equal(holds[0].reviewBody, body);
});

test('temporary, home and drive-letter forms get neutral descriptions and sentence punctuation survives', async () => {
  const tokens = ['/private/var', '~/', 'C:\\', '/tmp/'];
  const cases = [
    ['The path `/private/var/folders/ab/T/dir` is canonicalized.', 'The path the OS temporary-directory path is canonicalized.'],
    ['It writes /tmp/work/out, then fails.', 'It writes the OS temporary-directory path, then fails.'],
    ['It reads ~/config/settings.', 'It reads a user home-directory path.'],
    ['It reads C:\\Work\\proj\\file.txt.', 'It reads an absolute host path.'],
  ];
  for (const [problem, expected] of cases) {
    const { published, held } = await run(review(problem), tokens, null);
    assert.equal(held, undefined, problem);
    assert.ok(published.includes(`  - **Problem:** ${expected}`), published);
  }
});

test('relative paths, URLs and single-segment paths are not treated as host paths', async () => {
  const body = review('See docs/note.md, https://example.com/a/b/c and /tmp only; the hit is private_token.');
  const { published, held, scans } = await run(body, ['private_token'], null);
  assert.equal(published, undefined);
  assert.equal(held.code, 'PUBLIC_HYGIENE_HOLD');
  assert.equal(scans.length, 1);
});

test('a host path in the Summary paragraph is reworded', async () => {
  const body = review('Synthetic problem.').replace('Synthetic summary.', `The change resolves ${HOST}/a/b first.`);
  const { published, held } = await run(body, [HOST], null);
  assert.equal(held, undefined);
  assert.ok(published.includes('## Summary\nThe change resolves an absolute host path first.'));
});

test('a PR-quote hit and a reviewer-written path on one line are both reworded', async () => {
  const body = review(`The note says \`${TOKEN}\` and canonicalizes ${HOST}/x/y.`);
  const { published, held, logs } = await run(body, [TOKEN, HOST]);
  assert.equal(held, undefined);
  assert.ok(!published.includes(TOKEN) && !published.includes(HOST));
  assert.match(published, /The note says the text at docs\/note\.md:2 .* and canonicalizes an absolute host path\./);
  assert.ok(logs.some(value => value.includes('reviewer-prose')));
});

test('a host path in a code fence, File/Lines bullet, title or verdict is held as today', async () => {
  const cases = [
    review('Synthetic problem.', `\`\`\`\n${HOST}/a/b\n\`\`\``),
    review('Synthetic problem.').replace('docs/note.md', `${HOST}/a/b`),
    review('Synthetic problem.').replace('Synthetic finding title', `Title ${HOST}/a/b`),
    review('Synthetic problem.').replace('Comment only', `Comment only ${HOST}/a/b`),
  ];
  for (const body of cases) {
    const { published, held, holds, logs } = await run(body, [HOST], null);
    assert.equal(published, undefined);
    assert.equal(held.code, 'PUBLIC_HYGIENE_HOLD');
    assert.equal(holds[0].reviewBody, body);
    assert.ok(!logs.join('').includes('public_hygiene_reworded'));
  }
});

test('a remaining path hit holds the original body and preserves the second operand', async () => {
  const body = review(`It canonicalizes ${HOST}/a/b where callers require /api/v1.`);
  const { published, held, holds, scans } = await run(body, [HOST, '/api/v1'], null);
  assert.equal(published, undefined);
  assert.equal(held.code, 'PUBLIC_HYGIENE_HOLD');
  assert.equal(held.hold.recoveryReason, 'safe-rendering-unproven');
  assert.equal(scans.length, 3);
  assert.equal(scans[2], body.replace(`${HOST}/a/b`, 'an absolute host path'));
  assert.equal(holds[0].reviewBody, body);
});

test('prose recovery holds when the isolated path does not match the reported rule', async () => {
  const body = review(`It reads ${HOST}/a/b.`);
  const { published, held, holds, scans } = await run(body, [HOST], null, 1, 2);
  assert.equal(published, undefined);
  assert.equal(held?.hold.recoveryReason, 'safe-rendering-unproven');
  assert.equal(holds[0].reviewBody, body);
  assert.deepEqual(scans, [body, `${HOST}/a/b`]);
});
