// ADVISORYSETTLE-06: the GitHub adapter also redacts spans that carry inner whitespace (a scheme word
// followed by a token, a setting name followed by a separator and a value). A `[REDACTED]` in the
// verified body therefore stands for one non-empty span of the capture that contains no line break;
// spaces and tabs inside it are allowed. Everything else from ADVISORYSETTLE-05 holds: anchored,
// in-order matching, exact literal text between markers after line-ending normalization, and a
// fail-closed `version-mismatch` when there is no correspondence.
// Fixtures are synthetic (repo, PR, SHAs and review text) and run offline on a temp root. The spans
// are obviously fake words; the tests redact them by literal replacement, and the adapter's own
// patterns are deliberately not reproduced here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

import { captureReadyFindings, resolveFindingsCaptureIdentity } from '../src/findings-backlog.mjs';
import { openReviewStateDb, ensureReviewStateSchema } from '../src/review-state.mjs';
import { beginReviewerPass } from '../src/reviewer-pass-tokens.mjs';
import { updateReviewerPassBodyCapture } from '../src/review-body-capture.mjs';

const repo = 'example-org/sample-service';
const prNumber = 42;
const H2 = 'c'.repeat(40);
const MARKER = '[REDACTED]';
// Word, space, ten characters: the scheme-and-token shape.
const SCHEME_SPAN = 'Scheme abcdefghij';
// Name, spaces around a colon, value: the setting-and-value shape.
const SETTING_SPAN = 'sample_setting : placeholder';

const finding = (title, file) =>
  `- **${title}**\n  - **File:** \`${file}\`\n  - **Lines:** 3\n  - **Problem:** Synthetic advisory.\n`;
const CAPTURED_BODY = [
  '## Summary', `Synthetic review. The fixture header reads ${SCHEME_SPAN} in a comment.`, '',
  '## Blocking issues', '- None.', '',
  '## Non-blocking issues', finding('Rename helper', 'src/a.mjs') + finding('Add a doc line', 'docs/b.md'), '',
  '## Verdict', 'Comment only', '',
].join('\n');
const sha256 = text => createHash('sha256').update(text).digest('hex');

function seed(t, capturedBody = CAPTURED_BODY) {
  const rootDir = mkdtempSync(join(tmpdir(), 'advisorysettle-06-'));
  const db = openReviewStateDb(rootDir);
  ensureReviewStateSchema(db);
  t.after(() => { db.close(); rmSync(rootDir, { recursive: true, force: true }); });
  db.prepare(`INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,pr_state,revision_ref,review_status,reviewer_head_sha,posted_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(repo, prNumber, '2026-01-01', 'claude', 'open', H2, 'posted', H2, '2026-01-01T00:10:00.000Z');
  const key = { repo, prNumber, attemptNumber: 1, passKind: 'first-pass' };
  const pass = beginReviewerPass(rootDir, { ...key, reviewerClass: 'claude', headSha: H2 });
  updateReviewerPassBodyCapture(rootDir, { ...key, bodyMd: capturedBody, verdict: 'comment-only' });
  db.prepare('UPDATE reviewer_passes SET gh_comment_id=?, body_captured_at=? WHERE pass_id=?')
    .run('1', '2026-01-01T00:10:05.000Z', pass.pass_id);
  const setCapture = body => db.prepare('UPDATE reviewer_passes SET body_md=?').run(body);
  return { rootDir, db, setCapture };
}

const identity = (fx, verifiedBody) =>
  resolveFindingsCaptureIdentity({ rootDir: fx.rootDir, repo, prNumber, headSha: H2, verifiedBody });

function matcher(t) {
  const fx = seed(t);
  const resolve = (verified, captured) => {
    fx.setCapture(captured);
    try {
      return identity(fx, verified);
    } catch (error) {
      assert.match(error.message, /^findings-capture-not-current: version-mismatch /);
      return null;
    }
  };
  return {
    accepts: (verified, captured) => assert.deepEqual(resolve(verified, captured), { headSha: H2, version: sha256(captured) },
      `${JSON.stringify(verified)} should stand for ${JSON.stringify(captured)}`),
    refuses: (verified, captured) => assert.equal(resolve(verified, captured), null,
      `${JSON.stringify(verified)} must not stand for ${JSON.stringify(captured)}`),
  };
}

// Reproduction: on main (whitespace-free spans only) this refused version-mismatch on the same head.
test('a verified body with a word-space-token span redacted resolves to the capture and captures its findings', t => {
  const fx = seed(t);
  const verified = CAPTURED_BODY.replace(SCHEME_SPAN, MARKER);
  assert.notEqual(verified, CAPTURED_BODY);
  const resolved = identity(fx, verified);
  assert.deepEqual(resolved, { headSha: H2, version: sha256(CAPTURED_BODY) });
  // The identity is the capture's own, so the merge-boundary capture accepts it and queues both advisories.
  captureReadyFindings({ rootDir: fx.rootDir, repo, prNumber, ...resolved, count: 2 });
  assert.equal(fx.db.prepare('SELECT count(*) n FROM finding_backlog WHERE outcome IS NULL').get().n, 2);
});

test('a key-colon-value span with spaces around the colon is accepted', t => {
  const { accepts } = matcher(t);
  accepts(`config ${MARKER} here`, `config ${SETTING_SPAN} here`);
  accepts(`config ${MARKER}\nnext`, `config ${SETTING_SPAN}\r\nnext`);
});

test('a span with tabs and runs of spaces inside it is accepted', t => {
  const { accepts } = matcher(t);
  accepts(`a ${MARKER} b`, 'a word\t  other b');
});

test('two markers on one line separated by literal text both match', t => {
  const { accepts, refuses } = matcher(t);
  accepts(`x ${MARKER} and ${MARKER} y`, `x ${SCHEME_SPAN} and ${SETTING_SPAN} y`);
  // The separating literal must still be present, exactly, between the two spans.
  refuses(`x ${MARKER} and ${MARKER} y`, `x ${SCHEME_SPAN} or ${SETTING_SPAN} y`);
  // A literal that also occurs inside the first span: the split that fits the rest is found.
  accepts(`x ${MARKER} and ${MARKER} y`, 'x one and two and three y');
});

test('a marker whose only possible span crosses a line break refuses', t => {
  const { refuses } = matcher(t);
  refuses(`a ${MARKER} b`, 'a first\nsecond b');
  refuses(`a ${MARKER} b`, 'a first\r\nsecond b');
  refuses(`a ${MARKER} b`, 'a first\rsecond b');
  refuses(`a ${MARKER}`, 'a first\n');
  refuses(`${MARKER} b`, '\nsecond b');
  // Through the whole body: one marker for the tail of a line and the start of the next.
  const fx = seed(t);
  const verified = CAPTURED_BODY.replace(`${SCHEME_SPAN} in a comment.\n\n## Blocking`, `${MARKER} Blocking`);
  assert.throws(() => identity(fx, verified), /^Error: findings-capture-not-current: version-mismatch /);
});

test('a marker standing for an empty span refuses', t => {
  const { refuses } = matcher(t);
  refuses(`a ${MARKER} b`, 'a  b');
  refuses(`a ${MARKER}b`, 'a b');
  refuses(`a ${MARKER}\nb`, 'a \nb');
  refuses(`${MARKER}${MARKER}`, 'x');
  refuses(`a ${MARKER}`, 'a ');
});

test('anchoring, exact literals and markers at the ends still hold with inner spaces', t => {
  const { accepts, refuses } = matcher(t);
  accepts(`${MARKER} leads`, `${SCHEME_SPAN} leads`);
  accepts(`trails ${MARKER}`, `trails ${SCHEME_SPAN}`);
  accepts(MARKER, SCHEME_SPAN);
  accepts(`${MARKER}${MARKER}`, 'x y');
  // A marker may not swallow trailing or leading text that is not on the verified side.
  refuses(`trails ${MARKER}\nend`, `trails ${SCHEME_SPAN}\nend more`);
  refuses(`lead ${MARKER}`, `more lead ${SCHEME_SPAN}`);
  // An edit to literal text outside the span still refuses.
  refuses(`The ${MARKER} here.`, `Thee ${SCHEME_SPAN} here.`);
  // A literal marker in the capture still matches only a marker in the verified body.
  refuses('a b c', `a ${MARKER} c`);
});

test('marker-heavy verified bodies against long single-line and many-line captures stay bounded', t => {
  const fx = seed(t);
  const cases = [
    ['x '.repeat(20_000), `${`${MARKER} `.repeat(12)}z`],
    ['x y\n'.repeat(10_000), `${`${MARKER} `.repeat(12)}z`],
    // Many candidate starts on one long line, then a multi-character literal that only occurs far past
    // the line break: the line is swept once, not once per start (per start this took tens of seconds).
    [`${'aq'.repeat(20_000)}\n${'b'.repeat(200_000)}Z`, `${MARKER}q${MARKER}bbbbZ`],
    [`${'a'.repeat(20_000)}\n${'b'.repeat(200_000)}Z`, `${MARKER}${MARKER}bbbbZ`],
  ];
  for (const [captured, verified] of cases) {
    fx.setCapture(captured);
    const started = Date.now();
    assert.throws(() => identity(fx, verified), /version-mismatch/);
    assert.ok(Date.now() - started < 5_000, 'bounded by markers x body length, not quadratic or exponential');
  }
});
