-- Select the newest captured review per family on the latest captured head.
-- Keep the view usable by merge and late-capture triggers without rewriting rows.
CREATE VIEW finding_backlog_passes AS
  WITH captured AS NOT MATERIALIZED (
    SELECT pass_id, repo, pr_number, head_sha, body_md, body_captured_at, ended_at, started_at,
      coalesce(CASE WHEN json_valid(metadata_json) THEN nullif(json_extract(metadata_json, '$.reviewerAttribution.family'), '') END, reviewer_class) AS reviewer_family
    FROM reviewer_passes
    WHERE pass_kind IN ('first-pass','rereview')
      AND gh_comment_id IS NOT NULL AND trim(cast(gh_comment_id AS TEXT))<>''
      AND body_captured_at IS NOT NULL AND trim(body_captured_at)<>'' AND trim(body_md)<>''
  )
  SELECT p.* FROM captured p
  WHERE p.head_sha=(SELECT last.head_sha FROM captured last
      WHERE last.repo=p.repo AND last.pr_number=p.pr_number
      ORDER BY last.body_captured_at DESC, last.ended_at DESC, last.started_at DESC, last.pass_id DESC LIMIT 1)
    AND p.pass_id=(SELECT last.pass_id FROM captured last
      WHERE last.repo=p.repo AND last.pr_number=p.pr_number AND last.head_sha=p.head_sha
        AND last.reviewer_family=p.reviewer_family
      ORDER BY last.body_captured_at DESC, last.ended_at DESC, last.started_at DESC, last.pass_id DESC LIMIT 1);

DROP VIEW finding_backlog_candidates;
CREATE VIEW finding_backlog_candidates AS
  SELECT f.finding_id, p.repo, p.pr_number, f.head_sha, f.content_sha256, p.reviewer_family,
    CASE WHEN instr(path, '/') > 0 THEN substr(path, 1, instr(path, '/') - 1)
      ELSE coalesce(nullif(path, ''), '_uncited') END AS area
  FROM (SELECT *, CASE WHEN substr(trim(file, '` '),1,2)='./'
    THEN substr(trim(file, '` '),3) ELSE trim(file, '` ') END AS path
    FROM review_findings) f JOIN finding_backlog_passes p USING(pass_id)
  WHERE f.historical_projection=0 AND f.blocking=0 AND f.current_body=1
    AND f.head_sha=p.head_sha AND f.head_sha<>'';
