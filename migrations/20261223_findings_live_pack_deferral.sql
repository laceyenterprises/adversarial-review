ALTER TABLE finding_backlog ADD COLUMN live_pack_deferred INTEGER NOT NULL DEFAULT 0;
ALTER TABLE finding_batches ADD COLUMN deferred_findings_json TEXT;
