// The ONE reader for "the captured reviewer pass on a head" (ADVISORYSETTLE-04). The adversarial gate
// settles a PR's review from this pass and the findings capture persists findings from it, so both
// select it with this SQL (`readLatestCapturedPass` is the same filter without the head): a posted first-pass or re-review on exactly `headSha`, with a captured body
// and a GitHub review id, newest capture first. No imports: callers hand it an open review-state db.

const CAPTURED_PASS_FILTER = `repo = ? AND pr_number = ?
  AND pass_kind IN ('first-pass', 'rereview')
  AND gh_comment_id IS NOT NULL AND TRIM(CAST(gh_comment_id AS TEXT)) <> ''
  AND body_captured_at IS NOT NULL AND TRIM(body_captured_at) <> ''
  AND body_md IS NOT NULL AND TRIM(body_md) <> ''`;

const CAPTURED_PASS_ORDER = 'ORDER BY body_captured_at DESC, ended_at DESC, started_at DESC, pass_id DESC LIMIT 1';

const CAPTURED_PASS_COLUMNS = `pass_id, body_md, verdict, head_sha, body_captured_at, ended_at, started_at, status, gh_comment_id`;

export function readCapturedPassForHead(db, { repo, prNumber, headSha }) {
  return db.prepare(`SELECT ${CAPTURED_PASS_COLUMNS} FROM reviewer_passes
    WHERE ${CAPTURED_PASS_FILTER} AND head_sha = ? ${CAPTURED_PASS_ORDER}`).get(repo, prNumber, headSha) || null;
}

// The newest captured pass on ANY head: the pass the findings backlog's candidates view reads, since
// the final posted review replaces earlier passes, including earlier heads.
export function readLatestCapturedPass(db, { repo, prNumber }) {
  return db.prepare(`SELECT ${CAPTURED_PASS_COLUMNS} FROM reviewer_passes
    WHERE ${CAPTURED_PASS_FILTER} ${CAPTURED_PASS_ORDER}`).get(repo, prNumber) || null;
}
