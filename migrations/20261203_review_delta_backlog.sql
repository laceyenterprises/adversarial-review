-- A delta review supersedes advisories on its own head only.
DROP VIEW finding_backlog_candidates;
CREATE VIEW finding_backlog_candidates AS
  SELECT f.finding_id, p.repo, p.pr_number, f.head_sha, f.content_sha256,
    coalesce(CASE WHEN json_valid(p.metadata_json) THEN nullif(json_extract(p.metadata_json, '$.reviewerAttribution.family'), '') END, p.reviewer_class) AS reviewer_family,
    CASE WHEN instr(path, '/') > 0 THEN substr(path, 1, instr(path, '/') - 1)
      ELSE coalesce(nullif(path, ''), '_uncited') END AS area
  FROM (SELECT *, CASE WHEN substr(trim(file, '` '),1,2)='./'
    THEN substr(trim(file, '` '),3) ELSE trim(file, '` ') END AS path
    FROM review_findings) f JOIN reviewer_passes p USING(pass_id)
  WHERE f.historical_projection=0 AND f.blocking=0 AND f.current_body=1 AND f.head_sha IS NOT NULL AND f.head_sha<>''
    AND p.pass_id=(SELECT last.pass_id FROM reviewer_passes last
      WHERE last.repo=p.repo AND last.pr_number=p.pr_number AND last.head_sha=p.head_sha
        AND last.pass_kind IN ('first-pass','rereview') AND last.body_md IS NOT NULL
        AND last.gh_comment_id IS NOT NULL AND trim(cast(last.gh_comment_id AS TEXT))<>''
        AND last.body_captured_at IS NOT NULL AND trim(last.body_captured_at)<>'' AND trim(last.body_md)<>''
      ORDER BY last.body_captured_at DESC, last.ended_at DESC, last.started_at DESC, last.pass_id DESC LIMIT 1);
