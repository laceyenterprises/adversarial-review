import test from 'node:test';
import assert from 'node:assert/strict';
import { checkPrimaryChange } from '../src/ama/primary-change.mjs';
import { primaryChangeFixture } from './helpers/primary-change.mjs';

const headSha = 'c'.repeat(40);
const filename = 'src/timer.mjs';
const region = ['startTimer();', 'const delay = getDelay();', 'checkDelay(delay);', 'schedule(delay);', 'return delay;'];
const generated = ['// Generated settings', 'const floor = 1;', 'const ceiling = 20;', '// End settings'];

function insertion(anchor, next, lines) {
  return [`@@ -${anchor},0 +${next},${lines.length} @@`, ...lines.map(line => `+${line}`)].join('\n');
}

function evidence(primaryPatch, finalPatch) {
  const file = patch => ({
    filename, status: 'modified', patch,
    additions: patch.split('\n').filter(line => line.startsWith('+')).length,
    deletions: patch.split('\n').filter(line => line.startsWith('-')).length,
  });
  return { ...primaryChangeFixture(headSha), primaryFiles: [file(primaryPatch)], finalFiles: [file(finalPatch)] };
}

function check(primaryPatch, finalPatch) {
  return checkPrimaryChange(evidence(primaryPatch, finalPatch), headSha);
}

test('an indented primary line relocated from line 22 to line 43 is preserved', () => {
  assert.equal(check(insertion(21, 22, [region[1]]),
    insertion(42, 43, ['    const delay   = getDelay();'])).ok, true);
});

test('a displaced sequence needs one unused destination across the final patch', () => {
  for (const lines of [['return null;'], region]) {
    const primary = insertion(21, 22, lines);
    for (const final of [
      insertion(42, 43, [...lines, ...lines]),
      [insertion(42, 43, lines), insertion(60, 61 + lines.length, lines)].join('\n'),
    ]) {
      assert.equal(check(primary, final).reason, 'primary-change-reverted');
    }
  }
});

test('a direct match and a context alignment backed by the same addition count once', () => {
  const primary = insertion(21, 22, ['return null;']);
  const final = '@@ -42 +42,2 @@\n return null;\n+return null;';
  assert.equal(check(primary, final).ok, true);
});

test('a five-line region shifting down four lines is preserved across patch additions and context', () => {
  // The base contains the first line. Git can align it with either copy when
  // the author inserts the region immediately before it.
  const primary = insertion(21, 22, region);
  const final = [
    '@@ -21,2 +21,11 @@',
    ...generated.map(line => `+${line}`),
    ' // Timer setup',
    ` ${region[0]}`,
    ...region.slice(1).map(line => `+${line}`),
    `+${region[0]}`,
  ].join('\n');
  assert.equal(check(primary, final).ok, true);
});

test('Git can align a trailing context line with a preceding identical addition', () => {
  const primary = insertion(21, 22, region);
  const final = [
    '@@ -42 +42,6 @@',
    `+${region.at(-1)}`,
    ...region.slice(0, -1).map(line => `+${line}`),
    ` ${region.at(-1)}`,
  ].join('\n');
  assert.equal(check(primary, final).ok, true);
});

test('relocated blocks can swap order even when they share an opening line', () => {
  const schedule = [region[1], region[3]];
  const checkDelay = [region[1], region[2]];
  const primary = [insertion(21, 22, schedule), insertion(31, 34, checkDelay)].join('\n');
  const final = insertion(42, 43, [...checkDelay, ...schedule]);
  assert.equal(check(primary, final).ok, true);
});

test('a shorter relocated block leaves the only longer match available', () => {
  const short = region.slice(0, 2);
  const long = region.slice(0, 3);
  const primary = [insertion(21, 22, short), insertion(31, 34, long)].join('\n');
  const final = insertion(42, 43, [...long, ...short]);
  assert.equal(check(primary, final).ok, true);
});

test('relocated blocks cannot match across unrelated content or omitted patch lines', () => {
  const primary = insertion(21, 22, region);
  for (const final of [
    insertion(42, 43, [region[0], 'logTimer();', ...region.slice(1)]),
    [insertion(42, 43, [region[0]]), insertion(50, 52, region.slice(1))].join('\n'),
  ]) {
    assert.equal(check(primary, final).reason, 'primary-change-reverted');
  }
});

test('blank lines inside an observed destination span are ignored', () => {
  const primary = insertion(21, 22, region);
  const final = [
    '@@ -43 +43,6 @@',
    `+${region[0]}`,
    ' ',
    ...region.slice(1).map(line => `+${line}`),
  ].join('\n');
  assert.equal(check(primary, final).ok, true);
});

test('blank-padded reanchors in the same base hunk retain the byte-exact insertion proof', () => {
  const primary = '@@ -1 +1,2 @@\n+guard();\n ';
  assert.equal(check(primary, '@@ -1 +1,3 @@\n \n+guard();\n+').ok, true);

  for (const added of [
    [' guard();', ''], // Normalized equality cannot authorize changed indentation.
    ['guard();', ' '], // Padding must be an empty line, not whitespace.
    ['', 'guard();'], // The empty line must be on the correct edge.
  ]) {
    const final = ['@@ -1 +1,3 @@', ' ', ...added.map(line => `+${line}`)].join('\n');
    const result = check(primary, final);
    assert.equal(result.reason, 'primary-change-reverted', JSON.stringify(added));
    assert.equal(result.missingEvidence.evidence, 'reversal-authorization');
    assert.deepEqual(result.missingEvidence.regions, [{ start: 1, end: 1 }]);
  }
});

test('a relocated region with a changed, deleted or reordered line is still reverted', () => {
  const primary = insertion(21, 22, region);
  const candidates = [
    [...region.slice(0, 4), 'return 0;'],
    region.slice(0, 4),
    [region[1], region[0], ...region.slice(2)],
  ];
  for (const lines of candidates) {
    const result = check(primary, insertion(42, 43, lines));
    assert.equal(result.reason, 'primary-change-reverted');
    assert.equal(result.missingEvidence.evidence, 'reversal-authorization');
  }
});

test('an outright deletion is still reverted', () => {
  assert.equal(check(insertion(21, 22, [region[0]]),
    insertion(42, 43, generated)).reason, 'primary-change-reverted');
});

test('identical base context cannot cover a removed insertion', () => {
  const primary = insertion(21, 22, [region[0]]);
  const final = `@@ -42,2 +42,3 @@\n ${region[0]}\n+${generated[0]}\n // Timer setup`;
  assert.equal(check(primary, final).reason, 'primary-change-reverted');
});

test('a context match cannot borrow an addition across intervening content', () => {
  const primary = insertion(21, 22, region);
  const final = [
    '@@ -42,2 +42,7 @@',
    ` ${region[0]}`,
    ...region.slice(1).map(line => `+${line}`),
    ' // Timer setup',
    `+${region[0]}`,
  ].join('\n');
  assert.equal(check(primary, final).reason, 'primary-change-reverted');
});

test('an addition backing a context match cannot cover a second displaced region', () => {
  const primary = [insertion(21, 22, region), insertion(31, 37, [region[0]])].join('\n');
  const final = [
    '@@ -42 +42,6 @@',
    ` ${region[0]}`,
    ...region.slice(1).map(line => `+${line}`),
    `+${region[0]}`,
  ].join('\n');
  const result = check(primary, final);
  assert.equal(result.reason, 'primary-change-reverted');
  assert.deepEqual(result.missingEvidence.regions, [{ start: 32, end: 32 }]);
});

test('one surviving region covers only one of two primary copies', () => {
  const first = insertion(21, 22, region);
  const primary = [first, insertion(31, 37, region)].join('\n');
  for (const final of [first, insertion(42, 43, region)]) {
    const result = check(primary, final);
    assert.equal(result.reason, 'primary-change-reverted');
    assert.deepEqual(result.missingEvidence.regions, [{ start: 32, end: 32 }]);
  }
});

test('a partially reversed replacement reserves its surviving addition', () => {
  const replacement = '@@ -10,2 +10,2 @@\n-old1();\n-old2();\n+guard();\n+new2();';
  const duplicate = insertion(29, 30, ['guard();']);
  const final = '@@ -10 +10 @@\n-old1();\n+guard();';
  const input = evidence(replacement, final);
  const authorization = {
    commit: {
      sha: 'd'.repeat(40),
      author: { login: 'hammer-worker' },
      committer: { login: 'hammer-worker' },
      commit: { message: `Restore old2\n\nWorker-Class: hammer\nWorker-Ticket: HAM\nReviewed-Head: ${input.primaryHead}\nReversal-Authorized-By: PRR_partial finding=1 kind=blocking` },
      files: evidence(replacement, '@@ -11 +11 @@\n-new2();\n+old2();').finalFiles,
    },
    review: {
      node_id: 'PRR_partial', commit_id: input.primaryHead, state: 'CHANGES_REQUESTED',
      user: { login: 'lacey-claude-reviewer[bot]' },
      body: `## Blocking issues\n- **Restore old2**\n  - **File:** \`${filename}\`\n  - **Lines:** \`11\`\n  - **Problem:** new2 breaks callers.\n  - **Recommended fix:** Restore old2.\n## Non-blocking issues\n- None.\n## Verdict\nRequest changes`,
    },
    reviewedFiles: input.primaryFiles,
    parentFiles: input.primaryFiles,
  };
  input.reversalAuthorizations = [authorization];
  assert.equal(checkPrimaryChange(input, headSha).ok, true);

  input.primaryFiles = evidence([replacement, duplicate].join('\n'), final).primaryFiles;
  authorization.reviewedFiles = input.primaryFiles;
  authorization.parentFiles = input.primaryFiles;
  const result = checkPrimaryChange(input, headSha);
  assert.equal(result.reason, 'primary-change-reverted');
  assert.deepEqual(result.missingEvidence.regions, [{ start: 30, end: 30 }]);

  input.finalFiles = evidence(replacement, [final, insertion(42, 43, ['guard();'])].join('\n')).finalFiles;
  assert.equal(checkPrimaryChange(input, headSha).ok, true);
});

test('preserving the relocated addition cannot authorize restoring an author deletion', () => {
  const primary = `@@ -22 +22 @@\n-stopTimer();\n+${region[0]}`;
  for (const final of [
    insertion(42, 43, [region[0]]),
    `@@ -43 +43 @@\n-stopTimer();\n+${region[0]}`,
  ]) {
    const result = check(primary, final);
    assert.equal(result.reason, 'primary-change-reverted');
    assert.deepEqual(result.missingEvidence.regions, [{ start: 22, end: 23 }]);
  }
});

test('unchanged head content outside patch context cannot cover removed insertions', () => {
  const input = evidence(insertion(21, 22, region), insertion(42, 43, generated));
  const unchanged = Array(37).fill('// Setup');
  input.deadCodeSources = [{ path: filename, ref: headSha, text: [...region, ...unchanged, ...generated].join('\n') }];
  assert.equal(checkPrimaryChange(input, headSha).reason, 'primary-change-reverted');
});
